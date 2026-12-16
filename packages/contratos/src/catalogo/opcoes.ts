import { z } from 'zod';

/** Opções de variação reaproveitáveis por loja (Tamanho, Cor) e seus valores (P, M, Azul...). */
export const opcaoValorEntradaSchema = z.object({
  valor: z.string().trim().min(1).max(40),
  ordem: z.int().min(0).max(1000).default(0),
  /** Amostra da cor no painel e na loja (opcional). */
  corHex: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, { message: 'Use a cor no formato #RRGGBB.' })
    .nullable()
    .optional(),
});
export type OpcaoValorEntrada = z.infer<typeof opcaoValorEntradaSchema>;

export const criarOpcaoEntradaSchema = z.object({
  nome: z.string().trim().min(1).max(40),
  ordem: z.int().min(0).max(1000).default(0),
  valores: z.array(opcaoValorEntradaSchema).max(100).default([]),
});
export type CriarOpcaoEntrada = z.infer<typeof criarOpcaoEntradaSchema>;

export const atualizarOpcaoEntradaSchema = z
  .object({
    nome: z.string().trim().min(1).max(40),
    ordem: z.int().min(0).max(1000),
  })
  .partial();
export type AtualizarOpcaoEntrada = z.infer<typeof atualizarOpcaoEntradaSchema>;

export const atualizarOpcaoValorEntradaSchema = opcaoValorEntradaSchema.partial();
export type AtualizarOpcaoValorEntrada = z.infer<typeof atualizarOpcaoValorEntradaSchema>;

export const opcaoValorRespostaSchema = z.object({
  id: z.uuid(),
  valor: z.string(),
  ordem: z.int(),
  corHex: z.string().nullable(),
});
export type OpcaoValorResposta = z.infer<typeof opcaoValorRespostaSchema>;

export const opcaoRespostaSchema = z.object({
  id: z.uuid(),
  nome: z.string(),
  ordem: z.int(),
  valores: z.array(opcaoValorRespostaSchema),
});
export type OpcaoResposta = z.infer<typeof opcaoRespostaSchema>;

export const listaOpcoesRespostaSchema = z.object({ itens: z.array(opcaoRespostaSchema) });
export type ListaOpcoesResposta = z.infer<typeof listaOpcoesRespostaSchema>;
