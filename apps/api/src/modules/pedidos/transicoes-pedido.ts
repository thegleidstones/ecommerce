import type { StatusPedido } from '@ecommerce/contratos';

/*
 * Único lugar das transições de status do pedido (decisão 0006). `PedidosService.transicionar`
 * aplica a regra e o que acompanha cada mudança (reservas e evento).
 *
 *   aguardando_pagamento → pago | expirado | cancelado
 *   expirado → pago (pagamento tardio, fatia 5: reserva de novo e baixa; sem saldo, não muda)
 *   pago e cancelado são finais por ora (estorno e devolução entram com o gateway real). O
 *   cancelamento é deliberado, então um pagamento depois dele não reabre o pedido.
 */
const TRANSICOES: Record<StatusPedido, readonly StatusPedido[]> = {
  aguardando_pagamento: ['pago', 'expirado', 'cancelado'],
  pago: [],
  expirado: ['pago'],
  cancelado: [],
};

export function transicaoPermitida(de: StatusPedido, para: StatusPedido): boolean {
  return TRANSICOES[de].includes(para);
}

export type EfeitoNasReservas = 'baixar' | 'liberar' | 'reservar_e_baixar';

/**
 * O que acontece com as reservas numa transição. Pago a partir de aguardando baixa as reservas
 * ativas; a partir de expirado (já liberadas), reserva de novo e baixa.
 */
export function efeitoNasReservas(de: StatusPedido, para: StatusPedido): EfeitoNasReservas | null {
  if (para === 'pago') return de === 'expirado' ? 'reservar_e_baixar' : 'baixar';
  if (para === 'expirado' || para === 'cancelado') return 'liberar';
  return null;
}
