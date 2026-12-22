import type { MotivoDivergencia } from '@ecommerce/contratos';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { type AutorRegistro, registrarAuditoriaLoja } from '../../infra/auditoria/auditoria.js';
import type { Transacao } from '../../infra/banco/banco-loja.service.js';
import { gravarEventoOutbox } from '../../infra/banco/outbox.js';
import { pagamentos } from '../../infra/banco/schema/index.js';

/** Evento do outbox que pede ao worker o estorno (só ids; etapa 5, fatia 5a). */
export const EVENTO_ESTORNO_SOLICITADO = 'pagamento.estorno_solicitado';
/** Evento do outbox do estorno confirmado pelo provedor. */
export const EVENTO_PAGAMENTO_ESTORNADO = 'pagamento.estornado';
/** Evento do outbox do estorno que não se concluiu (só ids; etapa 6, fatia 4b). */
export const EVENTO_ESTORNO_FALHOU = 'pagamento.estorno_falhou';
/** Contestação encerrada: `desfecho` 'ganha' (o dinheiro ficou) ou 'perdida' (voltou; fatia 6a). */
export const EVENTO_CONTESTACAO_ENCERRADA = 'pagamento.contestacao_encerrada';

export interface PedidoDeEstorno {
  tenantId: string;
  pagamentoId: string;
  provedor: string;
  motivo: MotivoDivergencia;
  /** Estado do estorno antes deste pedido: null ou `falhou`. */
  estadoAnterior: string | null;
  /**
   * Pagamento que ainda não era divergente (pedido pago cancelado; etapa 5, fatia 9a): grava a
   * divergência com o motivo e este valor recebido, no mesmo UPDATE.
   */
  valorRecebidoCentavos?: number;
}

/**
 * Grava o pedido de estorno na transação de quem chama, que já travou o pagamento e conferiu que ele
 * pode ser devolvido: estorno `solicitado`, o evento que leva o worker ao provedor e a auditoria.
 */
export async function pedirEstorno(
  tx: Transacao,
  autor: AutorRegistro,
  pedido: PedidoDeEstorno,
): Promise<void> {
  const { tenantId, pagamentoId, valorRecebidoCentavos } = pedido;
  const [gravado] = await tx
    .update(pagamentos)
    .set({
      estornoEstado: 'solicitado',
      estornoSolicitadoEm: sql`now()`,
      estornoErroCodigo: null,
      ...(valorRecebidoCentavos === undefined
        ? {}
        : { divergencia: pedido.motivo, divergenteEm: sql`now()`, valorRecebidoCentavos }),
    })
    .where(and(eq(pagamentos.tenantId, tenantId), eq(pagamentos.id, pagamentoId)))
    .returning({ marca: sql<string>`${pagamentos.estornoSolicitadoEm}::text` });
  await gravarEventoOutbox(tx, {
    tenantId,
    tipo: EVENTO_ESTORNO_SOLICITADO,
    agregadoId: pagamentoId,
    // A marca (instante do pedido) faz um evento antigo não atender um pedido novo (I3).
    dados: { pagamentoId, marca: gravado!.marca },
    // Uma por pedido de estorno: tentar de novo depois de `falhou` gera outro evento.
    chaveIdempotencia: `${EVENTO_ESTORNO_SOLICITADO}:${pagamentoId}:${gravado!.marca}`,
  });
  await registrarAuditoriaLoja(tx, autor, tenantId, {
    acao: 'pagamento.estorno_solicitado',
    alvo: `pagamento:${pagamentoId}`,
    dados: {
      provedor: pedido.provedor,
      motivo: pedido.motivo,
      status_anterior: pedido.estadoAnterior,
    },
  });
}

/**
 * Conclui o estorno confirmado pelo provedor, na transação de quem chama: o pagamento passa a
 * `estornado` com o estorno `concluido`, e grava `pagamento.estornado` (só ids e valor) e a
 * auditoria. Guardado pelo estado: só um estorno `solicitado` ou `falhou` (a falha pode ter sido
 * uma resposta perdida de um estorno que o provedor fez) de um pagamento `aprovado`. false se nada
 * mudou (já concluído, ou sem estorno pedido aqui). Contestação aberta (chargeback depois do
 * pedido de estorno; etapa 5, fatia 6a) fica encerrada como `perdida` no mesmo UPDATE, com o
 * evento `pagamento.contestacao_encerrada` e a auditoria da contestação (fatia 6b).
 */
export async function concluirEstorno(
  tx: Transacao,
  autor: AutorRegistro,
  tenantId: string,
  pagamentoId: string,
): Promise<boolean> {
  const [concluido] = await tx
    .update(pagamentos)
    .set({
      status: 'estornado',
      estornoEstado: 'concluido',
      estornoErroCodigo: null,
      // Chargeback aberto depois do pedido de estorno (revisão da 6a, A1): o dinheiro voltou, a
      // contestação fica encerrada como perdida (o pagamento não pode seguir 'aberta' e estornado).
      contestacao: sql`case when ${pagamentos.contestacao} = 'aberta' then 'perdida' else ${pagamentos.contestacao} end`,
      contestacaoEncerradaEm: sql`case when ${pagamentos.contestacao} = 'aberta' then now() else ${pagamentos.contestacaoEncerradaEm} end`,
    })
    .where(
      and(
        eq(pagamentos.tenantId, tenantId),
        eq(pagamentos.id, pagamentoId),
        eq(pagamentos.status, 'aprovado'),
        inArray(pagamentos.estornoEstado, ['solicitado', 'falhou']),
      ),
    )
    .returning({
      pedidoId: pagamentos.pedidoId,
      provedor: pagamentos.provedor,
      // O que voltou ao comprador: o recebido (fatia 5b), que no motivo 'valor' difere do cobrado.
      valorCentavos: sql<number>`coalesce(${pagamentos.valorRecebidoCentavos}, ${pagamentos.valorCentavos})`,
      // O RETURNING vê a linha nova. 'perdida' exige status 'estornado' (CHECK
      // pagamentos_contestacao_coerente) e o WHERE exige 'aprovado' antes: se saiu 'perdida', foi
      // este UPDATE que encerrou a contestação.
      encerrouContestacao: sql<boolean>`${pagamentos.contestacao} = 'perdida'`,
    });
  if (!concluido) return false;
  await gravarEventoOutbox(tx, {
    tenantId,
    tipo: EVENTO_PAGAMENTO_ESTORNADO,
    agregadoId: pagamentoId,
    dados: {
      pagamentoId,
      pedidoId: concluido.pedidoId,
      valorCentavos: concluido.valorCentavos,
      // Etapa 5, fatia 6a: o estorno feito no provedor grava o mesmo evento com origem 'provedor'.
      origem: 'painel',
    },
    chaveIdempotencia: `${EVENTO_PAGAMENTO_ESTORNADO}:${pagamentoId}`,
  });
  await registrarAuditoriaLoja(tx, autor, tenantId, {
    acao: 'pagamento.estornado',
    alvo: `pagamento:${pagamentoId}`,
    dados: { provedor: concluido.provedor, status_novo: 'estornado' },
  });
  if (concluido.encerrouContestacao) {
    await gravarEventoOutbox(tx, {
      tenantId,
      tipo: EVENTO_CONTESTACAO_ENCERRADA,
      agregadoId: pagamentoId,
      dados: { pagamentoId, pedidoId: concluido.pedidoId, desfecho: 'perdida' },
      chaveIdempotencia: `${EVENTO_CONTESTACAO_ENCERRADA}:${pagamentoId}`,
    });
    await registrarAuditoriaLoja(tx, autor, tenantId, {
      acao: 'pagamento.contestacao_encerrada',
      alvo: `pagamento:${pagamentoId}`,
      dados: { provedor: concluido.provedor, motivo: 'perdida', status_novo: 'estornado' },
    });
  }
  return true;
}
