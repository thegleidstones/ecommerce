import type { StatusCobranca } from '../provedor-pagamento.js';

/** Status do Asaas em que o dinheiro entrou (docs/integracoes/asaas.md). */
const PAGO = new Set(['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH']);
/** Devolvido ao comprador por estorno. */
const ESTORNADO = new Set(['REFUNDED']);
/** Chargeback em qualquer fase (revisão da 5a, I1): pode ser revertido a favor da loja. */
const CONTESTADO = /^(CHARGEBACK_[A-Z_]+|AWAITING_CHARGEBACK_REVERSAL)$/;

/**
 * Status normalizado de uma cobrança do Asaas. Apagada (`deleted: true`) é cancelada, qualquer que
 * seja o status. O resto (PENDING, OVERDUE, AWAITING_RISK_ANALYSIS, REFUND_REQUESTED,
 * REFUND_IN_PROGRESS e status novos) fica pendente: nada é confirmado sem um status conhecido.
 * Dúvida registrada: CONFIRMED de conta pessoa física pode ser bloqueio cautelar de até 72 h.
 */
export function statusDoAsaas(status: string, apagada = false): StatusCobranca {
  if (apagada) return 'cancelado';
  if (PAGO.has(status)) return 'pago';
  if (ESTORNADO.has(status)) return 'estornado';
  if (CONTESTADO.test(status)) return 'contestado';
  return 'pendente';
}

/** Status da cobrança com estorno pedido e ainda não concluído (etapa 5, fatia 5a). */
const ESTORNO_EM_ANDAMENTO = new Set(['REFUND_REQUESTED', 'REFUND_IN_PROGRESS']);
/** Estorno da lista `refunds` que já não vai acontecer (os outros contam como vivos). */
const ESTORNO_MORTO = new Set(['CANCELLED']);

/**
 * Há estorno pedido e não concluído: o status da cobrança diz (REFUND_REQUESTED,
 * REFUND_IN_PROGRESS), ou a lista `refunds` tem um estorno que não foi cancelado (PENDING,
 * AWAITING_*, ou DONE com a cobrança ainda sem REFUNDED). O Asaas não tem chave de idempotência no
 * estorno: na dúvida, conta como em andamento e não pede outro (docs/integracoes/asaas.md). Sem o
 * campo `refunds` na resposta (`undefined`, diferente de `null` ou lista vazia): `null`, desconhecido
 * (revisão da 5a, I2).
 */
export function estornoEmAndamentoAsaas(
  status: string,
  estornos: readonly { status: string }[] | null | undefined,
): boolean | null {
  if (statusDoAsaas(status) === 'estornado') return false;
  if (ESTORNO_EM_ANDAMENTO.has(status)) return true;
  if (estornos === undefined) return null;
  return (estornos ?? []).some((e) => !ESTORNO_MORTO.has(e.status));
}
