import type { StatusPedido } from '@ecommerce/contratos';

/*
 * Único lugar das transições de status do pedido (decisão 0006). `PedidosService.transicionar`
 * aplica a regra e o que acompanha cada mudança (reservas e evento).
 *
 *   aguardando_pagamento → pago | expirado | cancelado
 *   pago, expirado e cancelado são finais por ora (estorno e devolução entram com o pagamento).
 */
const TRANSICOES: Record<StatusPedido, readonly StatusPedido[]> = {
  aguardando_pagamento: ['pago', 'expirado', 'cancelado'],
  pago: [],
  expirado: [],
  cancelado: [],
};

export function transicaoPermitida(de: StatusPedido, para: StatusPedido): boolean {
  return TRANSICOES[de].includes(para);
}

/** O que acontece com as reservas ao entrar em cada status. */
export function efeitoNasReservas(para: StatusPedido): 'baixar' | 'liberar' | null {
  if (para === 'pago') return 'baixar';
  if (para === 'expirado' || para === 'cancelado') return 'liberar';
  return null;
}
