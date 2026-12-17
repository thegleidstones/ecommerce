import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { pagamentos, pedidos } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { PedidosService } from '../pedidos/pedidos.service.js';
import { STATUS_PAGAMENTO_VIVO } from './cobranca-pedido.consumidor.js';
import {
  ConfirmacaoPagamentoService,
  type DesfechoConfirmacao,
} from './confirmacao-pagamento.service.js';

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
  ) {}

  /**
   * Expira um pedido vencido:
   *   1. Relê o pedido e a cobrança viva. Não aguarda mais pagamento, ou ainda no prazo: nada.
   *   2. Com cobrança `pendente` com id externo do provedor ativo, confirma fora de transação
   *      (consulta o provedor). Erro sobe e a fila repete: não expira sem saber, até
   *      LIMITE_SEM_CONSULTA_MS depois do prazo (aí expira, e a reconsulta cuida do resto).
   *   3. Numa transação, trava o pedido e, se ainda aguarda e venceu, passa a `expirado` (libera as
   *      reservas, grava `pedido.expirado`). O pagamento fica `pendente`: o Pix ainda pode ser pago,
   *      e o pagamento tardio reserva de novo (ConfirmacaoPagamentoService).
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
          status: pagamentos.status,
          provedor: pagamentos.provedor,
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
    if (pagamento?.status === 'pendente' && pagamento.idExterno) {
      if (pagamento.provedor === this.confirmacao.nomeProvedor) {
        try {
          await this.confirmacao.confirmarCobranca(tenantId, pagamento.idExterno);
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
      } else {
        // Troca de provedor com pedidos em aberto: o ativo não conhece a cobrança.
        this.logger.warn(
          { pedidoId },
          'cobrança de provedor que não é o ativo: expira sem consulta',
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
      return 'expirado';
    });
  }

  /**
   * Reconsulta a cobrança `pendente` de um pedido já expirado (webhook perdido depois da
   * expiração). Paga: o caminho tardio reserva de novo ou registra `sem_saldo`.
   */
  async reconsultarCobranca(pagamentoId: string): Promise<DesfechoConfirmacao> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const [pagamento] = await this.banco.transacao((tx) =>
      tx
        .select({
          status: pagamentos.status,
          provedor: pagamentos.provedor,
          idExterno: pagamentos.idExterno,
        })
        .from(pagamentos)
        .where(and(eq(pagamentos.tenantId, tenantId), eq(pagamentos.id, pagamentoId))),
    );
    if (
      !pagamento ||
      pagamento.status !== 'pendente' ||
      !pagamento.idExterno ||
      pagamento.provedor !== this.confirmacao.nomeProvedor
    ) {
      return 'ignorado';
    }
    return this.confirmacao.confirmarCobranca(tenantId, pagamento.idExterno);
  }
}

/** A hora vem do Node, como na criação do pedido (expiraEm calculado com o relógio da API). */
function vencido(pedido: { status: string; expiraEm: Date }): boolean {
  return pedido.status === 'aguardando_pagamento' && pedido.expiraEm.getTime() <= Date.now();
}
