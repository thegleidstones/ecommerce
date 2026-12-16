import { z } from 'zod';
import { listaPaginadaSchema, paginacaoConsultaSchema, slugSchema } from './comum.js';
import {
  camposFiscaisEntradaSchema,
  camposFiscaisRespostaSchema,
  pendenciaFiscalSchema,
} from './fiscal.js';
import { imagemLojaRespostaSchema, imagemRespostaSchema } from './imagens.js';
import {
  MAXIMO_VARIACOES_POR_PRODUTO,
  pendenciaPublicacaoSchema,
  variacaoEntradaSchema,
  variacaoLojaRespostaSchema,
  variacaoPainelRespostaSchema,
} from './variacoes.js';

export const statusProdutoSchema = z.enum(['rascunho', 'ativo', 'arquivado']);
export type StatusProduto = z.infer<typeof statusProdutoSchema>;

/** Arquivar tem rota própria (POST /painel/produtos/:id/arquivar). */
const statusEditavelSchema = z.enum(['rascunho', 'ativo']);

const camposBasicos = {
  nome: z.string().trim().min(2).max(150),
  /** Sem slug, a API gera a partir do nome. Mudar o slug mantém o antigo com 301. */
  slug: slugSchema,
  descricao: z.string().trim().max(10_000).nullable(),
  marca: z.string().trim().max(80).nullable(),
  status: statusEditavelSchema,
  categoriaIds: z.array(z.uuid()).max(20),
};

/**
 * POST /painel/produtos. Sem `variacoes`, a API cria a variação "Única" (preço zero, em
 * rascunho até completar). Com opções, prefira criar o produto e gerar a matriz.
 */
export const criarProdutoEntradaSchema = z
  .object({
    ...camposBasicos,
    slug: camposBasicos.slug.optional(),
    descricao: camposBasicos.descricao.optional(),
    marca: camposBasicos.marca.optional(),
    status: statusEditavelSchema.default('rascunho'),
    categoriaIds: camposBasicos.categoriaIds.default([]),
    variacoes: z.array(variacaoEntradaSchema).max(MAXIMO_VARIACOES_POR_PRODUTO).default([]),
  })
  .extend(camposFiscaisEntradaSchema.shape);
export type CriarProdutoEntrada = z.infer<typeof criarProdutoEntradaSchema>;

/** PATCH /painel/produtos/:id */
export const atualizarProdutoEntradaSchema = z
  .object(camposBasicos)
  .partial()
  .extend(camposFiscaisEntradaSchema.shape);
export type AtualizarProdutoEntrada = z.infer<typeof atualizarProdutoEntradaSchema>;

export const produtoPainelRespostaSchema = z
  .object({
    id: z.uuid(),
    nome: z.string(),
    slug: z.string(),
    descricao: z.string().nullable(),
    marca: z.string().nullable(),
    status: statusProdutoSchema,
    categoriaIds: z.array(z.uuid()),
    variacoes: z.array(variacaoPainelRespostaSchema),
    imagens: z.array(imagemRespostaSchema),
    /** Menor preço efetivo entre as variações ativas. */
    precoAPartirDeCentavos: z.int().nullable(),
    pendenciasFiscais: z.array(pendenciaFiscalSchema),
    pendenciasPublicacao: z.array(pendenciaPublicacaoSchema),
    criadoEm: z.iso.datetime(),
    atualizadoEm: z.iso.datetime(),
  })
  .extend(camposFiscaisRespostaSchema.shape);
export type ProdutoPainelResposta = z.infer<typeof produtoPainelRespostaSchema>;

/**
 * Produto na loja: sem custo, sem saldo exato, sem campos fiscais nem pendências. Montado a partir
 * do schema do painel para que um campo novo interno não vaze sem decisão explícita.
 */
export const produtoLojaRespostaSchema = produtoPainelRespostaSchema
  .pick({
    id: true,
    nome: true,
    slug: true,
    descricao: true,
    marca: true,
    categoriaIds: true,
    precoAPartirDeCentavos: true,
  })
  .extend({
    variacoes: z.array(variacaoLojaRespostaSchema),
    imagens: z.array(imagemLojaRespostaSchema),
  });
export type ProdutoLojaResposta = z.infer<typeof produtoLojaRespostaSchema>;

/** GET /painel/produtos?q=&status=&categoriaId=&pagina=&porPagina= */
export const listarProdutosConsultaSchema = paginacaoConsultaSchema.extend({
  /** Busca por nome, marca ou descrição (sem acento) e por SKU exato. */
  q: z.string().trim().min(1).max(100).optional(),
  status: statusProdutoSchema.optional(),
  categoriaId: z.uuid().optional(),
});
export type ListarProdutosConsulta = z.infer<typeof listarProdutosConsultaSchema>;

export const produtoResumoSchema = z.object({
  id: z.uuid(),
  nome: z.string(),
  slug: z.string(),
  marca: z.string().nullable(),
  status: statusProdutoSchema,
  precoAPartirDeCentavos: z.int().nullable(),
  totalVariacoes: z.int(),
  estoqueDisponivel: z.int(),
  /** URL da menor versão da primeira imagem pronta. */
  miniaturaUrl: z.url().nullable(),
  pendenciasFiscais: z.array(pendenciaFiscalSchema),
  atualizadoEm: z.iso.datetime(),
});
export type ProdutoResumo = z.infer<typeof produtoResumoSchema>;

export const listaProdutosRespostaSchema = listaPaginadaSchema(produtoResumoSchema);
export type ListaProdutosResposta = z.infer<typeof listaProdutosRespostaSchema>;

/** Corpo do 422 ao publicar sem o necessário. */
export const publicacaoRecusadaRespostaSchema = z.object({
  mensagem: z.string(),
  pendencias: z.array(pendenciaPublicacaoSchema),
});
export type PublicacaoRecusadaResposta = z.infer<typeof publicacaoRecusadaRespostaSchema>;
