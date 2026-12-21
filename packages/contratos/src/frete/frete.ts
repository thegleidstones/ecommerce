import { z } from 'zod';
import { documentoSchema } from '../lojas/lojas.js';
import { enderecoEntregaSchema, telefoneSchema } from '../pedidos/checkout.js';

/*
 * Dados de envio da loja (etapa 5, fatia 8a; decisão 0009): de onde saem os pacotes e o que o
 * checkout cobra quando o provedor de frete não responde. Só o dono lê e altera.
 */

/** Remetente das etiquetas e origem da cotação. */
export const remetenteFreteSchema = z.strictObject({
  nome: z.string().trim().min(2).max(120),
  documento: documentoSchema,
  telefone: telefoneSchema,
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  endereco: enderecoEntregaSchema,
  /** Como o lojista informa (inclusive "ISENTO"): a regra de cada estado não é conferida aqui. */
  inscricaoEstadual: z
    .string()
    .trim()
    .regex(/^[0-9A-Za-z./-]{1,20}$/, 'Inscrição estadual inválida.')
    .optional(),
});
export type RemetenteFrete = z.infer<typeof remetenteFreteSchema>;

/** Frete cobrado quando o provedor está fora do ar. */
export const contingenciaFreteSchema = z.strictObject({
  valorCentavos: z.int().min(0).max(1_000_000),
  prazoDias: z.int().min(0).max(90),
});
export type ContingenciaFrete = z.infer<typeof contingenciaFreteSchema>;

/** Dias que a loja leva para postar: somados ao prazo de toda opção de frete (fatia 8c). */
export const postagemDiasSchema = z.int().min(0).max(30);

/** PUT /painel/frete. `contingencia: null`: sem valor, o checkout pede nova tentativa. */
export const freteLojaSchema = z.strictObject({
  remetente: remetenteFreteSchema,
  contingencia: contingenciaFreteSchema.nullable(),
  postagemDias: postagemDiasSchema,
});
export type FreteLoja = z.infer<typeof freteLojaSchema>;

/** GET e PUT /painel/frete. `remetente: null`: a loja ainda não preencheu. */
export const freteLojaRespostaSchema = z.object({
  remetente: remetenteFreteSchema.nullable(),
  contingencia: contingenciaFreteSchema.nullable(),
  postagemDias: postagemDiasSchema,
});
export type FreteLojaResposta = z.infer<typeof freteLojaRespostaSchema>;
