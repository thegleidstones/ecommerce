import type { EstadoContestacao } from '@ecommerce/contratos';

/*
 * Conciliação no painel (etapa 5, fatia 6b; decisão 0008): rótulos e textos da contestação
 * (chargeback) e do estorno feito por fora do painel, na conta do provedor. O contrato não traz o
 * nome do provedor, então os textos falam em "provedor".
 */

export const ROTULO_CONTESTACAO: Record<EstadoContestacao, string> = {
  aberta: 'Contestado pelo comprador',
  ganha: 'Contestação ganha',
  perdida: 'Contestação perdida',
};

export const CLASSE_CONTESTACAO: Record<EstadoContestacao, string> = {
  aberta: 'etiqueta etiqueta-alerta',
  ganha: 'etiqueta etiqueta-sucesso',
  perdida: 'etiqueta etiqueta-alerta',
};

/** Selo curto da lista para o pedido com contestação aberta. */
export const SELO_CONTESTADO = 'Contestado';
export const SELO_ESTORNADO_FORA = 'Estornado no provedor';

export const ORIENTACAO_CONTESTACAO =
  'O comprador contestou a compra no cartão. Envie a defesa pela sua conta do provedor dentro do prazo dele.';
export const ORIENTACAO_ESTORNADO_FORA =
  'O dinheiro voltou ao comprador por fora do painel. O pedido continua pago: decida se ainda vai enviar.';
export const ORIENTACAO_ESTORNADO_FORA_CANCELADO =
  'O dinheiro voltou ao comprador por fora do painel, e o pedido está cancelado.';

/** Texto da faixa da lista com as contestações abertas. */
export function textoFaixaContestacoes(total: number, formatar: (n: number) => string): string {
  return total === 1
    ? '1 pedido contestado pelo comprador.'
    : `${formatar(total)} pedidos contestados pelo comprador.`;
}
