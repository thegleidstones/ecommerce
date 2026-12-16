import { z } from 'zod';
import { categoriaRespostaSchema } from '../catalogo/categorias.js';
import { listaPaginadaSchema, slugSchema } from '../catalogo/comum.js';
import { imagemLojaRespostaSchema } from '../catalogo/imagens.js';
import { produtoLojaRespostaSchema } from '../catalogo/produtos.js';

/*
 * Catálogo na vitrine (decisão 0005, fatia 2). Tudo derivado dos schemas da loja com .pick (lista
 * do que pode sair): custo, saldo exato, campos fiscais e status nunca aparecem.
 */

export const ORDENS_VITRINE = ['recentes', 'menor_preco', 'maior_preco'] as const;
export const ordemVitrineSchema = z.enum(ORDENS_VITRINE);
export type OrdemVitrine = z.infer<typeof ordemVitrineSchema>;

/** GET /vitrine/produtos?categoria=&ordem=&pagina=&porPagina= */
export const listarProdutosVitrineConsultaSchema = z.object({
  /** Slug da categoria; inclui as subcategorias. Categoria inexistente responde 404. */
  categoria: slugSchema.optional(),
  ordem: ordemVitrineSchema.default('recentes'),
  /** Teto de páginas: paginação profunda custa caro e não serve a quem navega. */
  pagina: z.coerce.number().int().min(1).max(500).default(1),
  porPagina: z.coerce.number().int().min(1).max(48).default(24),
});
export type ListarProdutosVitrineConsulta = z.infer<typeof listarProdutosVitrineConsultaSchema>;

/** Cartão de produto na listagem. */
export const produtoVitrineResumoSchema = produtoLojaRespostaSchema
  .pick({ id: true, nome: true, slug: true, marca: true, precoAPartirDeCentavos: true })
  .extend({
    /** Preço cheio da variação mais barata, só quando ela está em promoção ("de ... por"). */
    precoCheioCentavos: z.int().nullable(),
    /** Alguma variação ativa tem saldo. Nunca o saldo em si. */
    emEstoque: z.boolean(),
    /** Primeira imagem pronta. */
    imagem: imagemLojaRespostaSchema.nullable(),
  });
export type ProdutoVitrineResumo = z.infer<typeof produtoVitrineResumoSchema>;

export const listaProdutosVitrineRespostaSchema = listaPaginadaSchema(produtoVitrineResumoSchema);
export type ListaProdutosVitrineResposta = z.infer<typeof listaProdutosVitrineRespostaSchema>;

/**
 * GET /vitrine/produtos/:slug. Slug antigo devolve o atual (a loja responde 301). A API não usa o
 * 301 do HTTP: o fetch da loja seguiria sozinho e perderia a assinatura.
 */
export const produtoVitrineRespostaSchema = z.discriminatedUnion('tipo', [
  z.object({ tipo: z.literal('produto'), produto: produtoLojaRespostaSchema }),
  z.object({ tipo: z.literal('redirecionamento'), slug: slugSchema }),
]);
export type ProdutoVitrineResposta = z.infer<typeof produtoVitrineRespostaSchema>;

/** GET /vitrine/categorias: a árvore vem achatada (categoriaPaiId), na ordem de exibição. */
export const categoriaVitrineSchema = categoriaRespostaSchema.pick({
  id: true,
  nome: true,
  slug: true,
  categoriaPaiId: true,
  ordem: true,
});
export type CategoriaVitrine = z.infer<typeof categoriaVitrineSchema>;

export const listaCategoriasVitrineRespostaSchema = z.object({
  itens: z.array(categoriaVitrineSchema),
});
export type ListaCategoriasVitrineResposta = z.infer<typeof listaCategoriasVitrineRespostaSchema>;
