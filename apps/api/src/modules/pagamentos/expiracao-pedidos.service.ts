import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, inArray, isNotNull } from 'drizzle-orm';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { pagamentos, pedidos } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { PedidosService } from '../pedidos/pedidos.service.js';
import { STATUS_PAGAMENTO_VIVO } from './cobranca-pedido.consumidor.js';
import {
  ConfirmacaoPagamentoService,
  type DesfechoConfirmacao,
} from './confirmacao-pagamento.service.js';
import { ResolvedorProvedorPagamento } from './resolvedor-provedor-pagamento.js';

/** Por quanto tempo depois do prazo a expiração espera o provedor responder (ver expirarPedido). */
export const LIMITE_SEM_CONSULTA_MS = 60 * 60_000;

/** `ignorado`: o pedido não existe na loja, não aguarda mais pagamento ou ainda está no prazo. */
export type DesfechoExpiracao = 'ignorado' | 'pago' | 'expirado';

/**
 * Expiração dos pedidos e reconsulta de cobranças (etapa 4b, fatia 5; decisão 0006). Roda nos jobs
 * da fila `tarefas`, na loja do contexto (executarJobDaLoja). Fica em pagamentos porque consulta o
 * provedor antes de expirar.
 */
@Injectable()
export class ExpiracaoPedidosService {
  private readonly logger = new Logger(ExpiracaoPedidosService.name);

  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
    private readonly pedidos: PedidosService,
    private readonly confirmacao: ConfirmacaoPagamentoService,
    private readonly provedores: ResolvedorProvedorPagamento,
  ) {}

  /**
   * Expira um pedido vencido:
   *   1. Relê o pedido e a cobrança viva. Não aguarda mais pagamento, ou ainda no prazo: nada.
   *   2. Com cobrança `pendente` com id externo, confirma fora de transação (consulta o provedor
   *      dela, ativo ou não; sem integração com ele, expira sem consulta). Erro sobe e a fila
   *      repete: não expira sem saber, até
   *      LIMITE_SEM_CONSULTA_MS depois do prazo (aí expira, e a reconsulta cuida do resto).
   *   2b. Cartão (etapa 5, fatia 4a): a fatura do provedor vale até o fim do dia (o prazo lá é só a
   *      data), então, ainda pendente, cancela a cobrança no provedor, também fora de transação e com
   *      o mesmo limite de erro. Já paga: confirma de novo (o pedido fica pago).
   *   3. Numa transação, trava o pedido e, se ainda aguarda e venceu, passa a `expirado` (libera as
   *      reservas, grava `pedido.expirado`). O pagamento Pix fica `pendente`: ainda pode ser pago,
   *      e o pagamento tardio reserva de novo (ConfirmacaoPagamentoService). O de cartão cancelado no
   *      provedor passa a `cancelado`. `inexistente` (o provedor não a conhece, por exemplo depois de
   *      trocar a chave da conta) não prova que a fatura morreu: o pagamento fica `pendente` para a
   *      reconsulta (M2 da revisão da 4a).
   */
  async expirarPedido(pedidoId: string): Promise<DesfechoExpiracao> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const estado = await this.banco.transacao(async (tx) => {
      const [pedido] = await tx
        .select({ status: pedidos.status, expiraEm: pedidos.expiraEm })
        .from(pedidos)
        .where(and(eq(pedidos.tenantId, tenantId), eq(pedidos.id, pedidoId)));
      if (!pedido) return null;
      const [pagamento] = await tx
        .select({
          id: pagamentos.id,
          status: pagamentos.status,
          provedor: pagamentos.provedor,
          metodo: pagamentos.metodo,
          idExterno: pagamentos.idExterno,
        })
        .from(pagamentos)
        .where(
          and(
            eq(pagamentos.tenantId, tenantId),
            eq(pagamentos.pedidoId, pedidoId),
            inArray(pagamentos.status, [...STATUS_PAGAMENTO_VIVO]),
          ),
        )
        .orderBy(desc(pagamentos.createdAt))
        .limit(1);
      return { pedido, pagamento };
    });
    if (!estado || !vencido(estado.pedido)) return 'ignorado';

    const { pagamento } = estado;
    let canceladaNoProvedor = false;
    if (pagamento?.status === 'pendente' && pagamento.idExterno) {
      try {
        const desfecho = await this.confirmacao.confirmarCobranca(
          tenantId,
          pagamento.provedor,
          pagamento.idExterno,
        );
        if (desfecho === 'ignorado' && pagamento.metodo === 'cartao') {
          canceladaNoProvedor = await this.cancelarFatura(
            tenantId,
            pagamento.provedor,
            pagamento.idExterno,
          );
        }
      } catch (erro) {
        // Até 1 h depois do prazo, erro na confirmação sobe e a fila repete. Depois disso, expira
        // assim mesmo: um pedido que falha sempre não prende a reserva nem a varredura, e o
        // pagamento continua `pendente` para a reconsulta e o pagamento tardio.
        if (estado.pedido.expiraEm.getTime() + LIMITE_SEM_CONSULTA_MS > Date.now()) throw erro;
        this.logger.warn(
          { pedidoId, erro: erro instanceof Error ? erro.name : 'desconhecido' },
          'confirmação falhou por mais de 1 h depois do prazo: expira sem consulta',
        );
      }
    }

    return this.banco.transacao(async (tx) => {
      const [pedido] = await tx
        .select({ status: pedidos.status, expiraEm: pedidos.expiraEm })
        .from(pedidos)
        .where(and(eq(pedidos.tenantId, tenantId), eq(pedidos.id, pedidoId)))
        .for('update');
      if (!pedido) return 'ignorado';
      if (pedido.status === 'pago') return 'pago';
      if (!vencido(pedido)) return 'ignorado';
      await this.pedidos.transicionar(tx, tenantId, pedidoId, 'expirado');
      if (canceladaNoProvedor && pagamento) {
        // A fatura não aceita mais pagamento: a reconsulta não precisa mais olhar para ela.
        await tx
          .update(pagamentos)
          .set({ status: 'cancelado' })
          .where(
            and(
              eq(pagamentos.tenantId, tenantId),
              eq(pagamentos.id, pagamento.id),
              eq(pagamentos.status, 'pendente'),
              isNotNull(pagamentos.idExterno),
            ),
          );
      }
      return 'expirado';
    });
  }

  /**
   * Cancela a fatura do cartão no provedor (fora de transação). true só se o provedor a cancelou.
   * Já paga: confirma de novo e devolve false (o pedido fica pago pela confirmação, ou expira e o
   * pagamento segue o caminho tardio). `inexistente` ou sem integração com o provedor: false (o
   * pagamento fica `pendente`; a reconsulta cuida do resto).
   */
  private async cancelarFatura(
    tenantId: string,
    nomeProvedor: string,
    idExterno: string,
  ): Promise<boolean> {
    const provedor = await this.provedores.daLoja(tenantId, nomeProvedor);
    if (!provedor) return false;
    const desfecho = await provedor.cancelarCobranca(idExterno);
    if (desfecho === 'ja_paga') {
      await this.confirmacao.confirmarCobranca(tenantId, nomeProvedor, idExterno);
      return false;
    }
    if (desfecho === 'inexistente') {
      this.logger.warn({ provedor: nomeProvedor }, 'fatura do cartão desconhecida no provedor');
      return false;
    }
    return true;
  }

  /**
   * Reconsulta a cobrança `pendente` de um pedido já expirado (webhook perdido depois da
   * expiração). Paga: o caminho tardio reserva de novo ou registra `sem_saldo`. Cartão ainda
   * pendente (fatura criada depois de o pedido expirar, ou cancelamento que falhou): cancela no
   * provedor e, cancelada, o pagamento passa a `cancelado` (M1 da revisão da 4a).
   */
  async reconsultarCobranca(pagamentoId: string): Promise<DesfechoConfirmacao> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const [pagamento] = await this.banco.transacao((tx) =>
      tx
        .select({
          status: pagamentos.status,
          provedor: pagamentos.provedor,
          metodo: pagamentos.metodo,
          idExterno: pagamentos.idExterno,
        })
        .from(pagamentos)
        .where(and(eq(pagamentos.tenantId, tenantId), eq(pagamentos.id, pagamentoId))),
    );
    if (!pagamento || pagamento.status !== 'pendente' || !pagamento.idExterno) {
      return 'ignorado';
    }
    const desfecho = await this.confirmacao.confirmarCobranca(
      tenantId,
      pagamento.provedor,
      pagamento.idExterno,
    );
    if (
      desfecho === 'ignorado' &&
      pagamento.metodo === 'cartao' &&
      (await this.cancelarFatura(tenantId, pagamento.provedor, pagamento.idExterno))
    ) {
      await this.banco.transacao((tx) =>
        tx
          .update(pagamentos)
          .set({ status: 'cancelado' })
          .where(
            and(
              eq(pagamentos.tenantId, tenantId),
              eq(pagamentos.id, pagamentoId),
              eq(pagamentos.status, 'pendente'),
            ),
          ),
      );
    }
    return desfecho === 'sem_provedor' ? 'ignorado' : desfecho;
  }
}

/** A hora vem do Node, como na criação do pedido (expiraEm calculado com o relógio da API). */
function vencido(pedido: { status: string; expiraEm: Date }): boolean {
  return pedido.status === 'aguardando_pagamento' && pedido.expiraEm.getTime() <= Date.now();
}
