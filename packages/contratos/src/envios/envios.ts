import { z } from 'zod';
import { opcaoFreteSchema } from '../pedidos/checkout.js';

/*
 * Etiqueta de envio do pedido (etapa 5, fatia 8d; decisão 0009). O lojista com `envios.gerir` (dono
 * e gerente) compra, imprime e cancela; todos com `pedidos.ler` veem o envio no detalhe do pedido.
 * Uma etiqueta por volume. A compra e o cancelamento rodam no worker: as rotas respondem 202 e o
 * desfecho aparece no detalhe.
 */

/**
 * Confere o dígito verificador (módulo 11, pesos 2 a 9 da direita para a esquerda) da chave de
 * acesso da NF-e, com 44 dígitos.
 */
export function chaveNfeValida(chave: string): boolean {
  if (!/^\d{44}$/.test(chave)) return false;
  let soma = 0;
  let peso = 2;
  for (let i = 42; i >= 0; i--) {
    soma += Number(chave[i]) * peso;
    peso = peso === 9 ? 2 : peso + 1;
  }
  const resto = soma % 11;
  const digito = resto < 2 ? 0 : 11 - resto;
  return digito === Number(chave[43]);
}

/** Chave de acesso da NF-e (com ou sem espaços e pontuação): sai só com os 44 dígitos. */
export const chaveNfeSchema = z
  .string()
  .max(80)
  .transform((valor) => valor.replace(/\D/g, ''))
  .refine(chaveNfeValida, { message: 'Chave da NF-e inválida.' });

/**
 * Documento que acompanha a carga: a NF-e emitida fora da plataforma (chave) ou a declaração de
 * conteúdo. Qual é permitida no caso da loja não é decidido pelo código (dúvida na decisão 0009).
 */
export const documentoEnvioSchema = z.discriminatedUnion('tipo', [
  z.strictObject({ tipo: z.literal('declaracao') }),
  z.strictObject({ tipo: z.literal('nfe'), chave: chaveNfeSchema }),
]);
export type DocumentoEnvio = z.infer<typeof documentoEnvioSchema>;

/**
 * POST /painel/pedidos/:id/envio (202). `servicoId`: obrigatório quando o frete escolhido no checkout
 * não serve para a etiqueta (contingência, pedido anterior à cotação real, provedor trocado);
 * diferente do escolhido, a API cota de novo e usa o serviço pedido (o preço é o da cotação nova).
 */
export const compraEnvioEntradaSchema = z.strictObject({
  documento: documentoEnvioSchema,
  servicoId: z.string().min(1).max(64).optional(),
});
export type CompraEnvioEntrada = z.infer<typeof compraEnvioEntradaSchema>;

/**
 * POST /painel/pedidos/:id/envio/opcoes: cotação nova com os itens do pedido, para escolher o
 * serviço. Sem contingência: o provedor fora do ar responde 503 `frete_indisponivel`.
 */
export const opcoesEnvioRespostaSchema = z.object({ opcoes: z.array(opcaoFreteSchema) });
export type OpcoesEnvioResposta = z.infer<typeof opcoesEnvioRespostaSchema>;

/** POST /painel/pedidos/:id/envio/impressao: URL do provedor, pedida na hora e nunca guardada. */
export const impressaoEnvioRespostaSchema = z.object({ url: z.url() });
export type ImpressaoEnvioResposta = z.infer<typeof impressaoEnvioRespostaSchema>;

/**
 * `solicitado`: a compra está no worker. `comprado`: etiquetas pagas, nem todas geradas. `gerado`:
 * pronta para imprimir. `cancelamento_solicitado` → `cancelado` (o pedido pode comprar de novo).
 * `falhou`: ver `erroCodigo` (as etiquetas já pagas continuam pagas; tentar de novo não as compra
 * outra vez). `postado`, `entregue` e `nao_entregue` vêm do rastreio (fatia 8e): só avançam.
 */
export const estadoEnvioSchema = z.enum([
  'solicitado',
  'comprado',
  'gerado',
  'cancelamento_solicitado',
  'cancelado',
  'falhou',
  'postado',
  'entregue',
  'nao_entregue',
]);
export type EstadoEnvio = z.infer<typeof estadoEnvioSchema>;

export const estadoEtiquetaSchema = z.enum([
  'pendente',
  'no_carrinho',
  'comprada',
  'gerada',
  'cancelada',
  'postada',
  'entregue',
  'nao_entregue',
]);
export type EstadoEtiqueta = z.infer<typeof estadoEtiquetaSchema>;

/**
 * Código normalizado da falha (nunca texto do provedor). Ex.: `saldo_insuficiente` (recarregar a
 * carteira no provedor), `cancelamento_recusado` (já postada), `sem_confirmacao`.
 */
export const erroCodigoEnvioSchema = z.string().regex(/^[a-z0-9_]{1,64}$/);

export const etiquetaPainelSchema = z.object({
  /** Índice do volume (0, 1, ...). */
  volume: z.int().min(0),
  estado: estadoEtiquetaSchema,
  rastreio: z.string().nullable(),
  /** Página pública do rastreio (ver `urlRastreio`); null sem código. */
  urlRastreio: z.url({ protocol: /^https$/ }).nullable(),
  protocolo: z.string().nullable(),
});
export type EtiquetaPainel = z.infer<typeof etiquetaPainelSchema>;

/** Envio do pedido no detalhe do painel. A chave da NF-e não volta inteira: só os 4 últimos dígitos. */
export const envioPainelSchema = z.object({
  id: z.uuid(),
  estado: estadoEnvioSchema,
  servicoId: z.string(),
  nome: z.string(),
  transportadora: z.string().nullable(),
  documento: z.object({
    tipo: z.enum(['nfe', 'declaracao']),
    finalChave: z
      .string()
      .regex(/^\d{4}$/)
      .nullable(),
  }),
  erroCodigo: erroCodigoEnvioSchema.nullable(),
  etiquetas: z.array(etiquetaPainelSchema),
  solicitadoEm: z.iso.datetime(),
});
export type EnvioPainel = z.infer<typeof envioPainelSchema>;

/** Corpo dos 409 das rotas de envio. Nada muda. */
export const envioConflitoSchema = z.object({
  mensagem: z.string(),
  /**
   * `nao_pago`: o pedido não está pago. `pendencia_pagamento`: pagamento estornado ou com
   * contestação aberta. `envio_existente`: já há envio (ou etiquetas pagas impedem mudar documento e
   * serviço). `envio_em_andamento`: compra ou cancelamento em andamento. `servico_obrigatorio`:
   * informe `servicoId`. `servico_indisponivel`: o serviço não aparece mais na cotação.
   * `frete_indisponivel`: a loja não tem frete ativo. `sem_etiqueta`: o provedor ativo não gera
   * etiqueta. `nao_cancelavel`: só envio com etiqueta paga cancela. `sem_envio`: o pedido não tem
   * envio pronto para imprimir.
   */
  motivo: z.enum([
    'nao_pago',
    'pendencia_pagamento',
    'envio_existente',
    'envio_em_andamento',
    'servico_obrigatorio',
    'servico_indisponivel',
    'frete_indisponivel',
    'sem_etiqueta',
    'nao_cancelavel',
    'sem_envio',
  ]),
});
export type EnvioConflito = z.infer<typeof envioConflitoSchema>;
