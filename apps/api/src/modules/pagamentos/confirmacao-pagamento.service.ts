import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { BancoLoja, type Transacao } from '../../infra/banco/banco-loja.service.js';
import { gravarEventoOutbox } from '../../infra/banco/outbox.js';
import { pagamentos, pedidos } from '../../infra/banco/schema/index.js';
import {
  PedidosService,
  SemSaldoError,
  TransicaoInvalidaError,
} from '../pedidos/pedidos.service.js';
import {
  type CobrancaConsultada,
  PROVEDOR_PAGAMENTO,
  type ProvedorPagamento,
} from './provedor-pagamento.js';

/**
 * Motivos de `pagamento.divergente`: valor diferente, pago depois de o pedido ser cancelado, ou
 * pago depois de expirar sem saldo para reservar de novo (fatia 5).
 */
export type MotivoDivergencia = 'valor' | 'pedido_encerrado' | 'sem_saldo';

export type DesfechoConfirmacao =
  | 'ignorado'
  | 'ja_aprovado'
  | 'aprovado'
  | 'divergente_valor'
  | 'divergente_pedido_encerrado'
  | 'divergente_sem_saldo';

/**
 * Núcleo da confirmação de pagamento (fatias 4b e 5; decisão 0006), usado pelo consumidor de
 * `pagamento.notificado` e pela expiração (reconsulta de webhook perdido). Nada de fora é confiado:
 *   1. Fora de transação, consulta o estado real no provedor, na loja do contexto.
 *   2. Numa transação, trava o pagamento, confere o valor contra o pagamento e o pedido e, se tudo
 *      bate, aprova o pagamento, passa o pedido a `pago` e grava `pagamento.aprovado`. Divergência
 *      grava `pagamento.divergente` (só ids e motivo).
 * Erro do provedor sobe (a fila repete). Idempotente: pagamento já aprovado não muda; chaves de
 * evento determinísticas.
 */
@Injectable()
export class ConfirmacaoPagamentoService {
  private readonly logger = new Logger(ConfirmacaoPagamentoService.name);

  constructor(
    private readonly banco: BancoLoja,
    private readonly pedidos: PedidosService,
    @Inject(PROVEDOR_PAGAMENTO) private readonly provedor: ProvedorPagamento,
  ) {}

  get nomeProvedor(): string {
    return this.provedor.nome;
  }

  /** `tenantId` é a loja do contexto do job (nunca de dados externos). */
  async confirmarCobranca(tenantId: string, idExterno: string): Promise<DesfechoConfirmacao> {
    const consultada = await this.provedor.consultarCobranca(idExterno);
    if (!consultada) {
      this.logger.warn({ idExterno }, 'cobrança desconhecida na loja');
      return 'ignorado';
    }
    if (consultada.status !== 'pago') return 'ignorado';
    if (consultada.tenantId !== tenantId) {
      this.logger.warn({ idExterno }, 'cobrança consultada é de outra loja');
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
      // Cancelado, recusado ou estornado não volta a aprovado por confirmação.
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

    // O dinheiro entrou: o pagamento fica aprovado em qualquer desfecho daqui em diante.
    await tx
      .update(pagamentos)
      .set({ status: 'aprovado' })
      .where(and(eq(pagamentos.tenantId, tenantId), eq(pagamentos.id, pagamento.id)));

    const motivo = await this.pagarPedido(tx, tenantId, pagamento.pedidoId);
    if (motivo) {
      await this.divergente(tx, tenantId, pagamento, consultada.valorCentavos, motivo);
      this.logger.warn(
        { pagamentoId: pagamento.id, pedidoId: pagamento.pedidoId, motivo },
        'pagamento sem pedido a pagar: estorno manual',
      );
      return motivo === 'sem_saldo' ? 'divergente_sem_saldo' : 'divergente_pedido_encerrado';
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

  /**
   * Passa o pedido a `pago` num savepoint: o pagamento tardio (expirado → pago) reserva de novo e,
   * sem saldo, as reservas feitas até ali são desfeitas sem perder a aprovação do pagamento.
   * Devolve o motivo da divergência quando o pedido não pode ser pago. ReservasInconsistentesError
   * e erros de banco não são capturados: desfazem tudo e a fila repete.
   */
  private async pagarPedido(
    tx: Transacao,
    tenantId: string,
    pedidoId: string,
  ): Promise<'pedido_encerrado' | 'sem_saldo' | null> {
    await tx.execute(sql`savepoint pagar_pedido`);
    try {
      await this.pedidos.transicionar(tx, tenantId, pedidoId, 'pago');
    } catch (erro) {
      if (erro instanceof TransicaoInvalidaError || erro instanceof SemSaldoError) {
        await tx.execute(sql`rollback to savepoint pagar_pedido`);
        return erro instanceof SemSaldoError ? 'sem_saldo' : 'pedido_encerrado';
      }
      throw erro;
    }
    await tx.execute(sql`release savepoint pagar_pedido`);
    return null;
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
