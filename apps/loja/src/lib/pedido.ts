import type { PedidoResposta } from '@ecommerce/contratos';

/* Regras puras da página do pedido (fatia 4a): sem Next aqui, para os testes unitários. */

/**
 * Atualização sem JS (`<meta http-equiv="refresh">`, que a CSP não bloqueia) enquanto o pedido
 * aguarda pagamento no prazo: a cada 5 s até o Pix chegar; depois, a cada 15 s, para não atrapalhar
 * quem está copiando o código. Sem refresh depois do prazo, com a cobrança cancelada ou com o pedido encerrado.
 */
export function segundosAteAtualizar(pedido: PedidoResposta, agora: number): number | null {
  const estado = estadoPix(pedido, agora);
  if (estado?.tipo === 'gerando') return 5;
  if (estado?.tipo === 'codigo') return 15;
  return null;
}

export type EstadoPix =
  | { tipo: 'codigo'; codigo: string; prazo: string; simulavel: boolean }
  | { tipo: 'confirmado' }
  | { tipo: 'gerando' }
  | { tipo: 'vencido' }
  | { tipo: 'falhou' }
  | null;

/** O que a página mostra sobre o Pix. Código vencido nunca aparece (pagaria sem reserva). */
export function estadoPix(pedido: PedidoResposta, agora: number): EstadoPix {
  // Pago: a página mostra a confirmação e para de se atualizar.
  if (pedido.status === 'pago') return { tipo: 'confirmado' };
  if (pedido.status !== 'aguardando_pagamento') return null;
  const pagamento = pedido.pagamento;
  if (pagamento?.status === 'cancelado' || pagamento?.status === 'recusado') {
    return { tipo: 'falhou' };
  }
  const prazo = pagamento?.expiraEm ?? pedido.expiraEm;
  if (Date.parse(prazo) <= agora) return { tipo: 'vencido' };
  if (pagamento?.status === 'pendente' && pagamento.pixCopiaCola) {
    // O botão de teste só com o provedor falso e no prazo (a API decide em `simulavel`).
    return {
      tipo: 'codigo',
      codigo: pagamento.pixCopiaCola,
      prazo,
      simulavel: pagamento.simulavel,
    };
  }
  return { tipo: 'gerando' };
}
