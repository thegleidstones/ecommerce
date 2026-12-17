import { z } from 'zod';

/*
 * Pedidos (etapa 4b, fatia 2; decisão 0006). As transições de status ficam num só lugar, na API
 * (`modules/pedidos/transicoes-pedido.ts`); aqui só os valores aceitos.
 */

export const STATUS_PEDIDO = ['aguardando_pagamento', 'pago', 'expirado', 'cancelado'] as const;
export const statusPedidoSchema = z.enum(STATUS_PEDIDO);
export type StatusPedido = z.infer<typeof statusPedidoSchema>;

export const METODOS_PAGAMENTO = ['pix', 'cartao'] as const;
export const metodoPagamentoSchema = z.enum(METODOS_PAGAMENTO);
export type MetodoPagamento = z.infer<typeof metodoPagamentoSchema>;

/** Validade da reserva de estoque por método (fixa na plataforma, decidido em 16/12/2026). */
export const VALIDADE_RESERVA_MIN: Record<MetodoPagamento, number> = { pix: 30, cartao: 15 };

export const STATUS_RESERVA = ['ativa', 'baixada', 'liberada'] as const;
export const statusReservaSchema = z.enum(STATUS_RESERVA);
export type StatusReserva = z.infer<typeof statusReservaSchema>;

export const STATUS_PAGAMENTO = [
  'pendente',
  'aprovado',
  'recusado',
  'cancelado',
  'estornado',
] as const;
export const statusPagamentoSchema = z.enum(STATUS_PAGAMENTO);
export type StatusPagamento = z.infer<typeof statusPagamentoSchema>;

/** Item do pedido: foto do produto no momento da compra (não muda se o catálogo mudar). */
export const itemPedidoSchema = z.object({
  variacaoId: z.uuid(),
  produtoNome: z.string(),
  /** Valores da variação, ex.: "Azul / M". Vazio quando o produto não tem opções. */
  variacaoDescricao: z.string(),
  sku: z.string().nullable(),
  precoUnitarioCentavos: z.int().min(0),
  quantidade: z.int().min(1),
  totalCentavos: z.int().min(0),
});
export type ItemPedido = z.infer<typeof itemPedidoSchema>;

/**
 * Código Pix copia e cola: texto ASCII imprimível de até 512 caracteres (o BR Code real tem bem
 * menos). Conferido também ao gravar o que o provedor devolve.
 */
export const pixCopiaColaSchema = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[\x20-\x7E]+$/);

/**
 * Cobrança mais recente do pedido (fatia 4a): a viva, se houver. Sem id externo nem dado pessoal:
 * o código Pix não é dado do comprador. `pixCopiaCola` e `expiraEm` ficam nulos até o provedor
 * responder. `cancelado` = não foi possível gerar a cobrança.
 */
export const pagamentoPedidoSchema = z.object({
  status: statusPagamentoSchema,
  pixCopiaCola: pixCopiaColaSchema.nullable(),
  expiraEm: z.iso.datetime().nullable(),
  /**
   * A cobrança pode ser paga pelo botão de teste da loja (fatia 4b): só com o provedor falso,
   * status `pendente`, código presente e dentro do prazo.
   */
  simulavel: z.boolean(),
});
export type PagamentoPedido = z.infer<typeof pagamentoPedidoSchema>;

/** Pedido visto por quem comprou (sem dados pessoais: eles não voltam na resposta). */
export const pedidoRespostaSchema = z.object({
  id: z.uuid(),
  /** Sequencial por loja, a partir de 1. */
  numero: z.int().min(1),
  status: statusPedidoSchema,
  metodoPagamento: metodoPagamentoSchema,
  itens: z.array(itemPedidoSchema).min(1),
  subtotalCentavos: z.int().min(0),
  freteCentavos: z.int().min(0),
  totalCentavos: z.int().min(0),
  /** Até quando a reserva vale enquanto aguarda pagamento. */
  expiraEm: z.iso.datetime(),
  criadoEm: z.iso.datetime(),
  /** Cobrança viva mais recente, ou null enquanto o worker não a criou. */
  pagamento: pagamentoPedidoSchema.nullable(),
});
export type PedidoResposta = z.infer<typeof pedidoRespostaSchema>;

/**
 * Corpo do 409 de `POST /vitrine/pedidos/:id/simular-pagamento` (fatia 4b): o pedido não aguarda
 * pagamento, ou a cobrança não está pendente com código e no prazo.
 */
export const simulacaoPagamentoConflitoSchema = z.object({ motivo: z.literal('nao_simulavel') });
export type SimulacaoPagamentoConflito = z.infer<typeof simulacaoPagamentoConflitoSchema>;
