import { z } from 'zod';
import { slugSchema } from './comum.js';

export const criarCategoriaEntradaSchema = z.object({
  nome: z.string().trim().min(1).max(80),
  /** Sem slug, a API gera a partir do nome. */
  slug: slugSchema.optional(),
  categoriaPaiId: z.uuid().nullable().optional(),
  ordem: z.int().min(0).max(1000).default(0),
});
export type CriarCategoriaEntrada = z.infer<typeof criarCategoriaEntradaSchema>;

export const atualizarCategoriaEntradaSchema = z
  .object({
    nome: z.string().trim().min(1).max(80),
    slug: slugSchema,
    categoriaPaiId: z.uuid().nullable(),
    ordem: z.int().min(0).max(1000),
  })
  .partial();
export type AtualizarCategoriaEntrada = z.infer<typeof atualizarCategoriaEntradaSchema>;

export const categoriaRespostaSchema = z.object({
  id: z.uuid(),
  nome: z.string(),
  slug: z.string(),
  categoriaPaiId: z.uuid().nullable(),
  ordem: z.int(),
});
export type CategoriaResposta = z.infer<typeof categoriaRespostaSchema>;

export const listaCategoriasRespostaSchema = z.object({ itens: z.array(categoriaRespostaSchema) });
export type ListaCategoriasResposta = z.infer<typeof listaCategoriasRespostaSchema>;
