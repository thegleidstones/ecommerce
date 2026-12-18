import type { StatusCobranca } from '../provedor-pagamento.js';

/** Status do Asaas em que o dinheiro entrou (docs/integracoes/asaas.md). */
const PAGO = new Set(['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH']);
/** Devolvido ao comprador (estorno ou chargeback, em qualquer fase). */
const ESTORNADO = /^(REFUNDED|CHARGEBACK_[A-Z_]+)$/;

/**
 * Status normalizado de uma cobrança do Asaas. Apagada (`deleted: true`) é cancelada, qualquer que
 * seja o status. O resto (PENDING, OVERDUE, AWAITING_RISK_ANALYSIS, REFUND_REQUESTED,
 * REFUND_IN_PROGRESS e status novos) fica pendente: nada é confirmado sem um status conhecido.
 * Dúvida registrada: CONFIRMED de conta pessoa física pode ser bloqueio cautelar de até 72 h.
 */
export function statusDoAsaas(status: string, apagada = false): StatusCobranca {
  if (apagada) return 'cancelado';
  if (PAGO.has(status)) return 'pago';
  if (ESTORNADO.test(status)) return 'estornado';
  return 'pendente';
}
