import { and, eq, inArray, sql } from 'drizzle-orm';
import { type AutorRegistro, registrarAuditoriaLoja } from '../../infra/auditoria/auditoria.js';
import type { Transacao } from '../../infra/banco/banco-loja.service.js';
import { gravarEventoOutbox } from '../../infra/banco/outbox.js';
import { pagamentos } from '../../infra/banco/schema/index.js';

/** Evento do outbox que pede ao worker o estorno (só ids; etapa 5, fatia 5a). */
export const EVENTO_ESTORNO_SOLICITADO = 'pagamento.estorno_solicitado';
/** Evento do outbox do estorno confirmado pelo provedor. */
export const EVENTO_PAGAMENTO_ESTORNADO = 'pagamento.estornado';

/**
 * Conclui o estorno confirmado pelo provedor, na transação de quem chama: o pagamento passa a
 * `estornado` com o estorno `concluido`, e grava `pagamento.estornado` (só ids e valor) e a
 * auditoria. Guardado pelo estado: só um estorno `solicitado` ou `falhou` (a falha pode ter sido
 * uma resposta perdida de um estorno que o provedor fez) de um pagamento `aprovado`. false se nada
 * mudou (já concluído, ou sem estorno pedido aqui). Contestação aberta (chargeback depois do
 * pedido de estorno; etapa 5, fatia 6a) fica encerrada como `perdida` no mesmo UPDATE.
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
  return true;
}
