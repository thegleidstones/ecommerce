import type { PedidoResposta } from '@ecommerce/contratos';

/* Regras puras da página do pedido (fatia 4a): sem Next aqui, para os testes unitários. */

/**
 * Atualização sem JS (`<meta http-equiv="refresh">`, que a CSP não bloqueia) enquanto o pedido
 * aguarda pagamento no prazo: a cada 5 s até a cobrança chegar; com o código Pix, a cada 15 s, para
 * não atrapalhar quem está copiando; com a fatura do cartão (paga em outra aba), a cada 10 s. Sem
 * refresh depois do prazo, com a cobrança cancelada ou com o pedido encerrado.
 */
export function segundosAteAtualizar(pedido: PedidoResposta, agora: number): number | null {
  const estado = estadoPagamento(pedido, agora);
  if (estado?.tipo === 'gerando') return 5;
  if (estado?.tipo === 'fatura') return 10;
  if (estado?.tipo === 'codigo') return 15;
  return null;
}

export type EstadoPagamento =
  | { tipo: 'codigo'; codigo: string; prazo: string; simulavel: boolean }
  /**
   * Cartão pela fatura hospedada (etapa 5, fatia 4b): `url` é a página do provedor. Null no
   * provedor falso, que só tem o botão de teste (`simulavel`).
   */
  | { tipo: 'fatura'; url: string | null; prazo: string; simulavel: boolean }
  | { tipo: 'confirmado' }
  | { tipo: 'gerando' }
  | { tipo: 'vencido' }
  | { tipo: 'falhou' }
  /** Pedido cancelado com o dinheiro recebido (etapa 5, fatia 9b); a devolução pode ter falhado. */
  | { tipo: 'devolvendo' }
  | { tipo: 'devolvido' }
  | null;

/**
 * O que a página mostra sobre o pagamento. Código ou fatura vencidos nunca aparecem (pagaria sem
 * reserva).
 */
export function estadoPagamento(pedido: PedidoResposta, agora: number): EstadoPagamento {
  // Pago: a página mostra a confirmação e para de se atualizar.
  if (pedido.status === 'pago') return { tipo: 'confirmado' };
  const pagamento = pedido.pagamento;
  if (pedido.status === 'cancelado') {
    if (pagamento?.status === 'aprovado') return { tipo: 'devolvendo' };
    if (pagamento?.status === 'estornado') return { tipo: 'devolvido' };
    return null;
  }
  if (pedido.status !== 'aguardando_pagamento') return null;
  if (pagamento?.status === 'cancelado' || pagamento?.status === 'recusado') {
    return { tipo: 'falhou' };
  }
  const prazo = pagamento?.expiraEm ?? pedido.expiraEm;
  if (Date.parse(prazo) <= agora) return { tipo: 'vencido' };
  if (pagamento?.status !== 'pendente') return { tipo: 'gerando' };
  // O botão de teste só com o provedor falso e no prazo (a API decide em `simulavel`).
  const { simulavel } = pagamento;
  if (pedido.metodoPagamento === 'cartao') {
    if (pagamento.urlPagamento || simulavel) {
      return { tipo: 'fatura', url: pagamento.urlPagamento, prazo, simulavel };
    }
    return { tipo: 'gerando' };
  }
  if (pagamento.pixCopiaCola) {
    return { tipo: 'codigo', codigo: pagamento.pixCopiaCola, prazo, simulavel };
  }
  return { tipo: 'gerando' };
}

export interface Entrega {
  titulo: string;
  transportadora: string | null;
  rastreios: { codigo: string; url: string }[];
  /** Postado e ainda sem código: ele pode chegar até 1 dia útil depois. */
  aguardandoCodigo: boolean;
}

const TITULOS_ENTREGA = {
  postado: 'Postado',
  entregue: 'Entregue',
  nao_entregue: 'Não entregue: fale com a loja',
} as const;

/** O bloco "Entrega" (etapa 5, fatia 8e-b), ou null até a postagem. */
export function entregaDoPedido({ envio }: Pick<PedidoResposta, 'envio'>): Entrega | null {
  if (!envio) return null;
  return {
    titulo: TITULOS_ENTREGA[envio.situacao],
    transportadora: envio.transportadora,
    rastreios: envio.rastreios,
    aguardandoCodigo: envio.situacao === 'postado' && envio.rastreios.length === 0,
  };
}
