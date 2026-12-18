import { Injectable, Logger } from '@nestjs/common';
import type { DesfechoContestacao, MotivoDivergencia } from '@ecommerce/contratos';
import { and, eq, sql } from 'drizzle-orm';
import { autorDoContexto, registrarAuditoriaLoja } from '../../infra/auditoria/auditoria.js';
import { BancoLoja, type Transacao } from '../../infra/banco/banco-loja.service.js';
import { gravarEventoOutbox } from '../../infra/banco/outbox.js';
import { pagamentos, pedidos } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import {
  PedidosService,
  SemSaldoError,
  TransicaoInvalidaError,
} from '../pedidos/pedidos.service.js';
import { concluirEstorno, EVENTO_PAGAMENTO_ESTORNADO } from './estorno-pagamento.js';
import type { CobrancaConsultada } from './provedor-pagamento.js';
import { ResolvedorProvedorPagamento } from './resolvedor-provedor-pagamento.js';

/**
 * Motivos de `pagamento.divergente` (contrato, etapa 5, fatia 5a): valor diferente, pago depois de
 * o pedido ser cancelado, ou pago depois de expirar sem saldo para reservar de novo.
 */
export type { MotivoDivergencia };

/** Contestação (chargeback) aberta no provedor (etapa 5, fatia 6a): só ids. */
export const EVENTO_PAGAMENTO_CONTESTADO = 'pagamento.contestado';
/** Contestação encerrada: `desfecho` 'ganha' (o dinheiro ficou) ou 'perdida' (voltou). */
export const EVENTO_CONTESTACAO_ENCERRADA = 'pagamento.contestacao_encerrada';

export type DesfechoConfirmacao =
  | 'ignorado'
  /** A loja não tem (mais) integração com o provedor da cobrança, ou ele não vale aqui. */
  | 'sem_provedor'
  | 'ja_aprovado'
  | 'aprovado'
  | 'divergente_valor'
  | 'divergente_pedido_encerrado'
  | 'divergente_sem_saldo'
  /** O provedor confirmou o estorno pedido pelo dono (etapa 5, fatia 5a). */
  | 'estornado'
  /** O provedor devolveu o dinheiro sem estorno pedido aqui (etapa 5, fatia 6a). */
  | 'estornado_fora'
  /** Chargeback aberto no provedor (fatia 6a). */
  | 'contestado'
  | 'contestacao_ganha'
  | 'contestacao_perdida';

/** Pagamento travado para aplicar o estado do provedor. */
interface PagamentoTravado {
  id: string;
  pedidoId: string;
  status: string;
  valorCentavos: number;
  chaveIdempotencia: string;
  estornoEstado: string | null;
  contestacao: string | null;
  provedor: string;
}

/**
 * Núcleo da confirmação de pagamento (fatias 4b e 5; decisão 0006), usado pelo consumidor de
 * `pagamento.notificado`, pela expiração (reconsulta de webhook perdido) e pela conciliação diária
 * (etapa 5, fatia 6a). Nada de fora é confiado:
 *   1. Fora de transação, consulta o estado real no provedor da cobrança (a integração da loja com
 *      ele, ativa ou não: decisão 0008), na loja do contexto. A conciliação já tem o estado (da
 *      listagem do provedor) e entra direto em aplicarConsultada.
 *   2. Numa transação, trava o pagamento, confere o valor contra o pagamento e o pedido e, se tudo
 *      bate, aprova o pagamento, passa o pedido a `pago` e grava `pagamento.aprovado`. Divergência
 *      grava `pagamento.divergente` (só ids e motivo) e marca a divergência no pagamento, que fica
 *      `aprovado` (o dinheiro entrou) para o dono estornar (etapa 5, fatia 5a).
 *   3. Cobrança estornada no provedor: com estorno pedido aqui, conclui; com contestação aberta, a
 *      contestação foi perdida; sem nenhum dos dois, estorno feito no provedor (fatia 6a).
 *   4. Cobrança contestada (chargeback): abre a contestação; paga de novo com contestação aberta,
 *      a contestação foi ganha (fatia 6a).
 * Erro do provedor sobe (a fila repete). Idempotente: guardado pelo estado do pagamento; chaves de
 * evento determinísticas.
 */
@Injectable()
export class ConfirmacaoPagamentoService {
  private readonly logger = new Logger(ConfirmacaoPagamentoService.name);

  constructor(
    private readonly banco: BancoLoja,
    private readonly pedidos: PedidosService,
    private readonly provedores: ResolvedorProvedorPagamento,
    private readonly contexto: ContextoRequisicao,
  ) {}

  /**
   * `tenantId` é a loja do contexto do job (nunca de dados externos); `nomeProvedor`, o gravado no
   * pagamento ou no webhook aceito.
   */
  async confirmarCobranca(
    tenantId: string,
    nomeProvedor: string,
    idExterno: string,
  ): Promise<DesfechoConfirmacao> {
    const provedor = await this.provedores.daLoja(tenantId, nomeProvedor);
    if (!provedor) {
      this.logger.warn({ idExterno }, 'cobrança de provedor sem integração na loja');
      return 'sem_provedor';
    }
    const consultada = await provedor.consultarCobranca(idExterno);
    if (!consultada) {
      this.logger.warn({ idExterno }, 'cobrança desconhecida na loja');
      return 'ignorado';
    }
    return this.aplicarConsultada(tenantId, provedor.nome, consultada);
  }

  /**
   * Aplica o estado real de uma cobrança, já lido do provedor fora de transação (pela consulta ou
   * pela listagem da conciliação), numa transação curta com o pagamento travado. O pagamento é o do
   * id externo, e só se a chave da cobrança for a dele (duas lojas na mesma conta do provedor).
   */
  async aplicarConsultada(
    tenantId: string,
    nomeProvedor: string,
    consultada: CobrancaConsultada,
  ): Promise<DesfechoConfirmacao> {
    if (consultada.tenantId !== tenantId) {
      this.logger.warn({ idExterno: consultada.idExterno }, 'cobrança consultada é de outra loja');
      return 'ignorado';
    }
    if (
      consultada.status !== 'pago' &&
      consultada.status !== 'estornado' &&
      consultada.status !== 'contestado'
    ) {
      return 'ignorado';
    }
    return this.banco.transacao(async (tx) => {
      const pagamento = await this.travar(tx, tenantId, nomeProvedor, consultada);
      if (!pagamento) return 'ignorado';
      switch (consultada.status) {
        case 'estornado':
          return this.aplicarEstorno(tx, tenantId, pagamento);
        case 'contestado':
          return this.aplicarContestacao(tx, tenantId, pagamento);
        default:
          return this.aplicar(tx, tenantId, pagamento, consultada);
      }
    });
  }

  /** Trava o pagamento do id externo; null se não há, ou se a chave não é a da cobrança. */
  private async travar(
    tx: Transacao,
    tenantId: string,
    nomeProvedor: string,
    consultada: CobrancaConsultada,
  ): Promise<PagamentoTravado | null> {
    const [pagamento] = await tx
      .select({
        id: pagamentos.id,
        pedidoId: pagamentos.pedidoId,
        status: pagamentos.status,
        valorCentavos: pagamentos.valorCentavos,
        chaveIdempotencia: pagamentos.chaveIdempotencia,
        estornoEstado: pagamentos.estornoEstado,
        contestacao: pagamentos.contestacao,
        provedor: pagamentos.provedor,
      })
      .from(pagamentos)
      .where(
        and(
          eq(pagamentos.tenantId, tenantId),
          eq(pagamentos.provedor, nomeProvedor),
          eq(pagamentos.idExterno, consultada.idExterno),
        ),
      )
      .for('update');
    if (!pagamento) {
      this.logger.warn({ idExterno: consultada.idExterno }, 'cobrança sem pagamento na loja');
      return null;
    }
    if (pagamento.chaveIdempotencia !== consultada.chaveIdempotencia) {
      // Cobrança de outra loja na mesma conta do provedor, ou criada fora da plataforma.
      this.logger.warn({ pagamentoId: pagamento.id }, 'cobrança com outra chave');
      return null;
    }
    return pagamento;
  }

  /**
   * Cobrança estornada no provedor (webhook `PAYMENT_REFUNDED`, reconsulta ou conciliação):
   *   - estorno pedido pelo dono (`solicitado`/`falhou`): conclui (`pagamento.estornado`, origem
   *     painel);
   *   - contestação aberta: a contestação foi perdida, o pagamento fica `estornado`;
   *   - pagamento aprovado sem nenhum dos dois: estorno feito no provedor (à mão na conta dele). O
   *     pagamento fica `estornado` com `estornado_fora_em`, e o pedido continua como estava
   *     (cancelar pedido pago fica fora desta frente: o dono decide pelo painel).
   */
  private async aplicarEstorno(
    tx: Transacao,
    tenantId: string,
    pagamento: PagamentoTravado,
  ): Promise<DesfechoConfirmacao> {
    if (pagamento.estornoEstado === 'solicitado' || pagamento.estornoEstado === 'falhou') {
      const concluido = await concluirEstorno(
        tx,
        autorDoContexto(this.contexto.atual()),
        tenantId,
        pagamento.id,
      );
      return concluido ? 'estornado' : 'ignorado';
    }
    if (pagamento.status !== 'aprovado' || pagamento.estornoEstado !== null) {
      // Já estornado (por aqui ou pela conciliação), ou nunca aprovado: nada a fazer.
      if (pagamento.status !== 'estornado') {
        this.logger.warn(
          { pagamentoId: pagamento.id },
          'cobrança estornada sem pagamento aprovado',
        );
      }
      return 'ignorado';
    }
    if (pagamento.contestacao === 'aberta') {
      await this.encerrarContestacao(tx, tenantId, pagamento, 'perdida');
      return 'contestacao_perdida';
    }
    const [estornado] = await tx
      .update(pagamentos)
      .set({ status: 'estornado', estornadoForaEm: sql`now()` })
      .where(
        and(
          eq(pagamentos.tenantId, tenantId),
          eq(pagamentos.id, pagamento.id),
          eq(pagamentos.status, 'aprovado'),
        ),
      )
      .returning({
        valorCentavos: sql<number>`coalesce(${pagamentos.valorRecebidoCentavos}, ${pagamentos.valorCentavos})`,
      });
    if (!estornado) return 'ignorado';
    await gravarEventoOutbox(tx, {
      tenantId,
      tipo: EVENTO_PAGAMENTO_ESTORNADO,
      agregadoId: pagamento.id,
      dados: {
        pagamentoId: pagamento.id,
        pedidoId: pagamento.pedidoId,
        valorCentavos: estornado.valorCentavos,
        origem: 'provedor',
      },
      chaveIdempotencia: `${EVENTO_PAGAMENTO_ESTORNADO}:${pagamento.id}`,
    });
    await registrarAuditoriaLoja(tx, autorDoContexto(this.contexto.atual()), tenantId, {
      acao: 'pagamento.estornado_fora',
      alvo: `pagamento:${pagamento.id}`,
      dados: { provedor: pagamento.provedor, status_novo: 'estornado' },
    });
    this.logger.warn({ pagamentoId: pagamento.id }, 'pagamento estornado no provedor');
    return 'estornado_fora';
  }

  /**
   * Chargeback aberto no provedor: o pagamento aprovado fica com a contestação `aberta` (o status
   * não muda: o dinheiro pode voltar a favor da loja) e grava `pagamento.contestado`. Uma
   * contestação por pagamento: já aberta, ganha ou perdida, nada muda.
   */
  private async aplicarContestacao(
    tx: Transacao,
    tenantId: string,
    pagamento: PagamentoTravado,
  ): Promise<DesfechoConfirmacao> {
    if (pagamento.status !== 'aprovado' || pagamento.contestacao !== null) {
      if (pagamento.contestacao === null) {
        this.logger.warn({ pagamentoId: pagamento.id }, 'contestação sem pagamento aprovado');
      }
      return 'ignorado';
    }
    await tx
      .update(pagamentos)
      .set({ contestacao: 'aberta', contestacaoEm: sql`now()` })
      .where(and(eq(pagamentos.tenantId, tenantId), eq(pagamentos.id, pagamento.id)));
    await gravarEventoOutbox(tx, {
      tenantId,
      tipo: EVENTO_PAGAMENTO_CONTESTADO,
      agregadoId: pagamento.id,
      dados: {
        pagamentoId: pagamento.id,
        pedidoId: pagamento.pedidoId,
        valorCentavos: pagamento.valorCentavos,
      },
      chaveIdempotencia: `${EVENTO_PAGAMENTO_CONTESTADO}:${pagamento.id}`,
    });
    await registrarAuditoriaLoja(tx, autorDoContexto(this.contexto.atual()), tenantId, {
      acao: 'pagamento.contestado',
      alvo: `pagamento:${pagamento.id}`,
      dados: { provedor: pagamento.provedor },
    });
    this.logger.warn({ pagamentoId: pagamento.id }, 'pagamento contestado (chargeback)');
    return 'contestado';
  }

  /** Encerra a contestação aberta: ganha (fica aprovado) ou perdida (passa a estornado). */
  private async encerrarContestacao(
    tx: Transacao,
    tenantId: string,
    pagamento: PagamentoTravado,
    desfecho: DesfechoContestacao,
  ): Promise<void> {
    await tx
      .update(pagamentos)
      .set({
        contestacao: desfecho,
        contestacaoEncerradaEm: sql`now()`,
        ...(desfecho === 'perdida' ? { status: 'estornado' } : {}),
      })
      .where(and(eq(pagamentos.tenantId, tenantId), eq(pagamentos.id, pagamento.id)));
    await gravarEventoOutbox(tx, {
      tenantId,
      tipo: EVENTO_CONTESTACAO_ENCERRADA,
      agregadoId: pagamento.id,
      dados: { pagamentoId: pagamento.id, pedidoId: pagamento.pedidoId, desfecho },
      chaveIdempotencia: `${EVENTO_CONTESTACAO_ENCERRADA}:${pagamento.id}`,
    });
    await registrarAuditoriaLoja(tx, autorDoContexto(this.contexto.atual()), tenantId, {
      acao: 'pagamento.contestacao_encerrada',
      alvo: `pagamento:${pagamento.id}`,
      dados: {
        provedor: pagamento.provedor,
        motivo: desfecho,
        ...(desfecho === 'perdida' ? { status_novo: 'estornado' } : {}),
      },
    });
  }

  private async aplicar(
    tx: Transacao,
    tenantId: string,
    pagamento: PagamentoTravado,
    consultada: CobrancaConsultada,
  ): Promise<DesfechoConfirmacao> {
    if (pagamento.status === 'aprovado' && pagamento.contestacao === 'aberta') {
      // Paga de novo com a contestação aberta: a disputa terminou a favor da loja.
      await this.encerrarContestacao(tx, tenantId, pagamento, 'ganha');
      return 'contestacao_ganha';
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
        'pagamento sem pedido a pagar: aguarda o estorno pelo dono',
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

  /**
   * Marca a divergência no pagamento (etapa 5, fatia 5a) e grava o evento, na mesma transação. O
   * pagamento fica `aprovado`: o dinheiro entrou (no caso `valor` ele ainda estava `pendente`).
   * `aprovado` ocupa o lugar da cobrança viva como `pendente`, e a expiração e a reconsulta só
   * olham pendentes, então nada mais o trata como cobrança aberta. A primeira divergência fica.
   */
  private async divergente(
    tx: Transacao,
    tenantId: string,
    pagamento: { id: string; pedidoId: string; valorCentavos: number },
    valorPagoCentavos: number,
    motivo: MotivoDivergencia,
  ) {
    await tx
      .update(pagamentos)
      .set({
        status: 'aprovado',
        divergencia: sql`coalesce(${pagamentos.divergencia}, ${motivo})`,
        divergenteEm: sql`coalesce(${pagamentos.divergenteEm}, now())`,
        valorRecebidoCentavos: sql`coalesce(${pagamentos.valorRecebidoCentavos}, ${valorPagoCentavos}::integer)`,
      })
      .where(and(eq(pagamentos.tenantId, tenantId), eq(pagamentos.id, pagamento.id)));
    await gravarEventoOutbox(tx, {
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
