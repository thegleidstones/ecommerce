import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { BancoLoja, type Transacao } from '../../infra/banco/banco-loja.service.js';
import { gravarEventoOutbox } from '../../infra/banco/outbox.js';
import { pagamentos, pedidos } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import type { ConsumidorEvento } from '../../infra/eventos/consumidores.js';
import type { DadosJobEvento } from '../../infra/filas/filas.js';
import { PedidosService, TransicaoInvalidaError } from '../pedidos/pedidos.service.js';
import {
  type CobrancaConsultada,
  PROVEDOR_PAGAMENTO,
  type ProvedorPagamento,
} from './provedor-pagamento.js';
import { EVENTO_PAGAMENTO_NOTIFICADO } from './webhooks-pagamento.service.js';

const dadosNotificacaoSchema = z.object({
  provedor: z.string().min(1),
  idExterno: z.string().min(1).max(200),
  webhookId: z.uuid(),
});

/** Motivos de `pagamento.divergente`: valor diferente, ou pago depois de o pedido encerrar. */
export type MotivoDivergencia = 'valor' | 'pedido_encerrado';

export type DesfechoConfirmacao =
  'ignorado' | 'ja_aprovado' | 'aprovado' | 'divergente_valor' | 'divergente_pedido_encerrado';

/**
 * Confirma o pagamento a partir de um webhook aceito (`pagamento.notificado`; fatia 4b, decisão
 * 0006). Nada do webhook é confiado:
 *   1. Fora de transação, consulta o estado real no provedor, na loja do contexto.
 *   2. Numa transação, trava o pagamento, confere o valor contra o pagamento e o pedido e, se tudo
 *      bate, aprova o pagamento, passa o pedido a `pago` (baixa as reservas) e grava
 *      `pagamento.aprovado`. Divergência grava `pagamento.divergente` (só ids e motivo).
 * Idempotente: pagamento já aprovado não muda; chaves de evento determinísticas.
 */
@Injectable()
export class ConfirmacaoPagamentoConsumidor implements ConsumidorEvento {
  readonly nome = 'confirmacao-pagamento';
  readonly tipos: readonly string[] = [EVENTO_PAGAMENTO_NOTIFICADO];
  private readonly logger = new Logger(ConfirmacaoPagamentoConsumidor.name);

  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
    private readonly pedidos: PedidosService,
    @Inject(PROVEDOR_PAGAMENTO) private readonly provedor: ProvedorPagamento,
  ) {}

  async tratar(evento: DadosJobEvento): Promise<void> {
    await this.confirmar(evento);
  }

  /** Igual a tratar, devolvendo o desfecho (testes). */
  async confirmar(evento: DadosJobEvento): Promise<DesfechoConfirmacao> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const dados = dadosNotificacaoSchema.safeParse(evento.dados);
    if (!dados.success) {
      this.logger.warn({ eventoId: evento.eventoId }, 'notificação de pagamento malformada');
      return 'ignorado';
    }
    const { idExterno, webhookId } = dados.data;
    // Webhook de outro provedor (troca de provedor com eventos na fila): o ativo não o conhece.
    if (dados.data.provedor !== this.provedor.nome) {
      this.logger.warn({ webhookId }, 'notificação de provedor que não é o ativo');
      return 'ignorado';
    }

    const consultada = await this.provedor.consultarCobranca(idExterno);
    if (!consultada) {
      this.logger.warn({ webhookId }, 'cobrança da notificação desconhecida na loja');
      return 'ignorado';
    }
    if (consultada.status !== 'pago') return 'ignorado';
    if (consultada.tenantId !== tenantId) {
      this.logger.warn({ webhookId }, 'cobrança consultada é de outra loja');
      return 'ignorado';
    }

    return this.banco.transacao((tx) => this.aplicar(tx, tenantId, consultada));
  }

  private async aplicar(
    tx: Transacao,
    tenantId: string,
    consultada: CobrancaConsultada,
  ): Promise<DesfechoConfirmacao> {
    const [pagamento] = await tx
      .select({
        id: pagamentos.id,
        pedidoId: pagamentos.pedidoId,
        status: pagamentos.status,
        valorCentavos: pagamentos.valorCentavos,
      })
      .from(pagamentos)
      .where(
        and(
          eq(pagamentos.tenantId, tenantId),
          eq(pagamentos.provedor, this.provedor.nome),
          eq(pagamentos.idExterno, consultada.idExterno),
        ),
      )
      .for('update');
    if (!pagamento) {
      this.logger.warn({ idExterno: consultada.idExterno }, 'cobrança paga sem pagamento na loja');
      return 'ignorado';
    }
    if (pagamento.status === 'aprovado') return 'ja_aprovado';
    if (pagamento.status !== 'pendente') {
      // Cancelado, recusado ou estornado não volta a aprovado por webhook.
      this.logger.warn({ pagamentoId: pagamento.id }, 'pagamento encerrado recebeu confirmação');
      return 'ignorado';
    }

    const [pedido] = await tx
      .select({ totalCentavos: pedidos.totalCentavos })
      .from(pedidos)
      .where(and(eq(pedidos.tenantId, tenantId), eq(pedidos.id, pagamento.pedidoId)));
    if (!pedido) return 'ignorado';

    if (
      consultada.valorCentavos !== pagamento.valorCentavos ||
      consultada.valorCentavos !== pedido.totalCentavos
    ) {
      await this.divergente(tx, tenantId, pagamento, consultada.valorCentavos, 'valor');
      this.logger.warn(
        { pagamentoId: pagamento.id, pedidoId: pagamento.pedidoId },
        'pagamento com valor divergente: pedido não pago',
      );
      return 'divergente_valor';
    }

    await tx
      .update(pagamentos)
      .set({ status: 'aprovado' })
      .where(and(eq(pagamentos.tenantId, tenantId), eq(pagamentos.id, pagamento.id)));

    try {
      // ReservasInconsistentesError não é capturado: desfaz tudo e a fila repete.
      await this.pedidos.transicionar(tx, pagamento.pedidoId, 'pago');
    } catch (erro) {
      if (!(erro instanceof TransicaoInvalidaError)) throw erro;
      // Pago depois de o pedido expirar ou ser cancelado: o dinheiro entrou, o pedido não volta.
      // O pagamento fica aprovado e o estorno é manual (transicionar lança antes de escrever).
      await this.divergente(tx, tenantId, pagamento, consultada.valorCentavos, 'pedido_encerrado');
      this.logger.warn(
        { pagamentoId: pagamento.id, pedidoId: pagamento.pedidoId },
        'pagamento de pedido encerrado: estorno manual',
      );
      return 'divergente_pedido_encerrado';
    }

    await gravarEventoOutbox(tx, {
      tenantId,
      tipo: 'pagamento.aprovado',
      agregadoId: pagamento.id,
      dados: {
        pagamentoId: pagamento.id,
        pedidoId: pagamento.pedidoId,
        valorCentavos: pagamento.valorCentavos,
      },
      chaveIdempotencia: `pagamento.aprovado:${pagamento.id}`,
    });
    return 'aprovado';
  }

  private divergente(
    tx: Transacao,
    tenantId: string,
    pagamento: { id: string; pedidoId: string; valorCentavos: number },
    valorPagoCentavos: number,
    motivo: MotivoDivergencia,
  ) {
    return gravarEventoOutbox(tx, {
      tenantId,
      tipo: 'pagamento.divergente',
      agregadoId: pagamento.id,
      dados: {
        pagamentoId: pagamento.id,
        pedidoId: pagamento.pedidoId,
        motivo,
        valorCentavos: pagamento.valorCentavos,
        valorPagoCentavos,
      },
      chaveIdempotencia: `pagamento.divergente:${pagamento.id}:${motivo}`,
    });
  }
}
