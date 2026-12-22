import { z } from 'zod';
import { envioCompradorSchema } from '../envios/rastreio.js';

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

/**
 * Validade da reserva de estoque por método (fixa na plataforma, decidido em 16/12/2026). Cartão com
 * 30 min desde a etapa 5, fatia 4a: o comprador paga numa página externa (a fatura do provedor).
 */
export const VALIDADE_RESERVA_MIN: Record<MetodoPagamento, number> = { pix: 30, cartao: 30 };

/**
 * Formas de pagamento que a loja aceita numa integração (etapa 5, fatia 4a): pelo menos uma, sem
 * repetição. O provedor precisa suportar cada uma (a API confere).
 */
export const metodosPagamentoIntegracaoSchema = z
  .array(metodoPagamentoSchema)
  .min(1)
  .max(METODOS_PAGAMENTO.length)
  .refine((metodos) => new Set(metodos).size === metodos.length, { message: 'método repetido' });
export type MetodosPagamentoIntegracao = z.infer<typeof metodosPagamentoIntegracaoSchema>;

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

/**
 * Por que o dinheiro de um pagamento precisa voltar ao comprador (etapa 5, fatia 5a): valor
 * diferente do pedido, pedido já encerrado (cancelado), ou pago depois de expirar sem estoque para
 * reservar de novo. `pedido_cancelado` (fatia 9a): o pedido estava pago e a loja o cancelou.
 */
export const MOTIVOS_DIVERGENCIA = [
  'valor',
  'pedido_encerrado',
  'sem_saldo',
  'pedido_cancelado',
] as const;
export const motivoDivergenciaSchema = z.enum(MOTIVOS_DIVERGENCIA);
export type MotivoDivergencia = z.infer<typeof motivoDivergenciaSchema>;

/**
 * Estorno de um pagamento divergente (fatia 5a): pedido ao provedor (`solicitado`), confirmado por
 * ele (`concluido`, o pagamento fica `estornado`) ou recusado (`falhou`, o dono pode tentar de
 * novo). Sempre o valor total recebido.
 */
export const ESTADOS_ESTORNO = ['solicitado', 'concluido', 'falhou'] as const;
export const estadoEstornoSchema = z.enum(ESTADOS_ESTORNO);
export type EstadoEstorno = z.infer<typeof estadoEstornoSchema>;

/**
 * Contestação (chargeback) de um pagamento aprovado, vista pela conciliação com o provedor (etapa 5,
 * fatia 6a): `aberta` enquanto a disputa corre, `ganha` (o dinheiro ficou com a loja) ou `perdida`
 * (o dinheiro voltou ao comprador e o pagamento fica `estornado`).
 */
export const ESTADOS_CONTESTACAO = ['aberta', 'ganha', 'perdida'] as const;
export const estadoContestacaoSchema = z.enum(ESTADOS_CONTESTACAO);
export type EstadoContestacao = z.infer<typeof estadoContestacaoSchema>;

/**
 * Quem originou o estorno do evento `pagamento.estornado` (fatia 6a): o dono pelo painel (pagamento
 * divergente) ou o próprio provedor (estorno feito à mão na conta do provedor, achado pela
 * conciliação ou pelo webhook).
 */
export const ORIGENS_ESTORNO = ['painel', 'provedor'] as const;
export const origemEstornoSchema = z.enum(ORIGENS_ESTORNO);
export type OrigemEstorno = z.infer<typeof origemEstornoSchema>;

/** Desfecho da contestação encerrada (evento `pagamento.contestacao_encerrada`). */
export const DESFECHOS_CONTESTACAO = ['ganha', 'perdida'] as const;
export const desfechoContestacaoSchema = z.enum(DESFECHOS_CONTESTACAO);
export type DesfechoContestacao = z.infer<typeof desfechoContestacaoSchema>;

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
 * Página de pagamento do provedor (etapa 5, fatia 4a: a fatura hospedada do cartão). Só https, até
 * 500 caracteres. A API confere também o host (só os do provedor).
 */
export const urlPagamentoSchema = z.url({ protocol: /^https$/ }).max(500);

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
   * Página do provedor onde o comprador paga com cartão (etapa 5, fatia 4a: fatura hospedada; nenhum
   * dado de cartão passa pela plataforma). Null no Pix, no cartão do provedor falso e até o provedor
   * responder.
   */
  urlPagamento: urlPagamentoSchema.nullable(),
  /**
   * A cobrança pode ser paga pelo botão de teste da loja (fatia 4b): só com o provedor falso,
   * status `pendente`, cobrança criada no provedor e dentro do prazo.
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
  /** Entrega (etapa 5, fatia 8e): null até a postagem. */
  envio: envioCompradorSchema.nullable(),
});
export type PedidoResposta = z.infer<typeof pedidoRespostaSchema>;

/**
 * Corpo do 409 de `POST /vitrine/pedidos/:id/simular-pagamento` (fatia 4b): o pedido não aguarda
 * pagamento, ou a cobrança não está pendente com código e no prazo.
 */
export const simulacaoPagamentoConflitoSchema = z.object({ motivo: z.literal('nao_simulavel') });
export type SimulacaoPagamentoConflito = z.infer<typeof simulacaoPagamentoConflitoSchema>;
