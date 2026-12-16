import {
  pendenciasFiscais,
  pendenciasPublicacao,
  precoEfetivo,
  type ImagemResposta,
  type ProdutoLojaResposta,
  type ProdutoPainelResposta,
  type VariacaoPainelResposta,
} from '@ecommerce/contratos';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { versoesPublicas } from '../../infra/armazenamento/caminhos.js';
import {
  estoqueSaldos,
  imagensProduto,
  opcaoValores,
  opcoes,
  produtoCategorias,
  produtos,
  variacaoValores,
  variacoes,
} from '../../infra/banco/schema/index.js';
import type { Transacao } from '../../infra/banco/banco-loja.service.js';

export type LinhaProduto = typeof produtos.$inferSelect;
type LinhaImagem = typeof imagensProduto.$inferSelect;

export function paraImagem(linha: LinhaImagem, baseUrl: string | undefined): ImagemResposta {
  return {
    id: linha.id,
    status: linha.status,
    ordem: linha.ordem,
    textoAlternativo: linha.textoAlternativo,
    opcaoValorId: linha.opcaoValorId,
    versoes:
      linha.status === 'pronta'
        ? versoesPublicas(
            baseUrl,
            {
              tenantId: linha.tenantId,
              produtoId: linha.produtoId,
              imagemId: linha.id,
              versao: linha.versao,
            },
            linha.larguras,
          )
        : [],
  };
}

/** Variações (com valores e saldo) de um produto, na ordem de exibição. */
export async function carregarVariacoes(
  tx: Transacao,
  produtoId: string,
): Promise<VariacaoPainelResposta[]> {
  const linhas = await tx
    .select({ variacao: variacoes, saldo: estoqueSaldos })
    .from(variacoes)
    .leftJoin(
      estoqueSaldos,
      and(
        eq(estoqueSaldos.tenantId, variacoes.tenantId),
        eq(estoqueSaldos.variacaoId, variacoes.id),
      ),
    )
    .where(and(eq(variacoes.produtoId, produtoId), isNull(variacoes.excluidoEm)))
    .orderBy(asc(variacoes.ordem), asc(variacoes.createdAt));
  if (linhas.length === 0) return [];

  const valores = await tx
    .select({
      variacaoId: variacaoValores.variacaoId,
      opcaoId: opcoes.id,
      opcao: opcoes.nome,
      opcaoOrdem: opcoes.ordem,
      valorId: opcaoValores.id,
      valor: opcaoValores.valor,
    })
    .from(variacaoValores)
    .innerJoin(
      opcaoValores,
      and(
        eq(opcaoValores.tenantId, variacaoValores.tenantId),
        eq(opcaoValores.id, variacaoValores.opcaoValorId),
      ),
    )
    .innerJoin(
      opcoes,
      and(eq(opcoes.tenantId, opcaoValores.tenantId), eq(opcoes.id, opcaoValores.opcaoId)),
    )
    .where(
      inArray(
        variacaoValores.variacaoId,
        linhas.map((l) => l.variacao.id),
      ),
    )
    .orderBy(asc(opcoes.ordem), asc(opcoes.nome));

  return linhas.map(({ variacao: v, saldo }) => ({
    id: v.id,
    produtoId: v.produtoId,
    sku: v.sku,
    precoCentavos: v.precoCentavos,
    precoPromocionalCentavos: v.precoPromocionalCentavos,
    custoCentavos: v.custoCentavos,
    gtin: v.gtin,
    pesoG: v.pesoG,
    alturaMm: v.alturaMm,
    larguraMm: v.larguraMm,
    comprimentoMm: v.comprimentoMm,
    ativa: v.ativa,
    valores: valores
      .filter((x) => x.variacaoId === v.id)
      .map(({ opcaoId, opcao, valorId, valor }) => ({ opcaoId, opcao, valorId, valor })),
    estoque: { disponivel: saldo?.disponivel ?? 0, reservado: saldo?.reservado ?? 0 },
  }));
}

/** Menor preço efetivo entre as variações ativas. */
export function precoAPartirDe(lista: VariacaoPainelResposta[]): number | null {
  const precos = lista.filter((v) => v.ativa).map(precoEfetivo);
  return precos.length > 0 ? Math.min(...precos) : null;
}

/** Produto completo do painel, ou null se não existir na loja (ou estiver excluído). */
export async function carregarProduto(
  tx: Transacao,
  id: string,
  baseUrlImagens: string | undefined,
): Promise<ProdutoPainelResposta | null> {
  const [p] = await tx
    .select()
    .from(produtos)
    .where(and(eq(produtos.id, id), isNull(produtos.excluidoEm)));
  if (!p) return null;
  const [categorias, lista, imagens] = [
    await tx
      .select({ id: produtoCategorias.categoriaId })
      .from(produtoCategorias)
      .where(eq(produtoCategorias.produtoId, id)),
    await carregarVariacoes(tx, id),
    await tx
      .select()
      .from(imagensProduto)
      .where(and(eq(imagensProduto.produtoId, id), isNull(imagensProduto.excluidoEm)))
      .orderBy(asc(imagensProduto.ordem), asc(imagensProduto.createdAt)),
  ];
  const fiscais = {
    ncm: p.ncm,
    cest: p.cest,
    origem: p.origem as ProdutoPainelResposta['origem'],
    unidade: p.unidade as ProdutoPainelResposta['unidade'],
    cfopPadrao: p.cfopPadrao,
    cstCsosn: p.cstCsosn,
  };
  return {
    id: p.id,
    nome: p.nome,
    slug: p.slug,
    descricao: p.descricao,
    marca: p.marca,
    status: p.status,
    categoriaIds: categorias.map((c) => c.id),
    variacoes: lista,
    imagens: imagens.map((i) => paraImagem(i, baseUrlImagens)),
    precoAPartirDeCentavos: precoAPartirDe(lista),
    pendenciasFiscais: pendenciasFiscais(fiscais),
    pendenciasPublicacao: pendenciasPublicacao(lista),
    criadoEm: p.createdAt.toISOString(),
    atualizadoEm: p.updatedAt.toISOString(),
    ...fiscais,
  };
}

/**
 * Produto para a vitrine (rota pública futura): só variações ativas, só imagens prontas, sem custo,
 * saldo exato ou campos fiscais. A forma final é garantida pelo schema da loja (lista de permitidos).
 */
export function paraLoja(produto: ProdutoPainelResposta): ProdutoLojaResposta {
  const ativas = produto.variacoes.filter((v) => v.ativa);
  return {
    id: produto.id,
    nome: produto.nome,
    slug: produto.slug,
    descricao: produto.descricao,
    marca: produto.marca,
    categoriaIds: produto.categoriaIds,
    precoAPartirDeCentavos: precoAPartirDe(ativas),
    imagens: produto.imagens
      .filter((i) => i.status === 'pronta')
      .map(({ id, ordem, textoAlternativo, opcaoValorId, versoes }) => ({
        id,
        ordem,
        textoAlternativo,
        opcaoValorId,
        versoes,
      })),
    variacoes: ativas.map((v) => ({
      id: v.id,
      produtoId: v.produtoId,
      sku: v.sku,
      precoCentavos: v.precoCentavos,
      precoPromocionalCentavos: v.precoPromocionalCentavos,
      gtin: v.gtin,
      pesoG: v.pesoG,
      alturaMm: v.alturaMm,
      larguraMm: v.larguraMm,
      comprimentoMm: v.comprimentoMm,
      valores: v.valores,
      emEstoque: v.estoque.disponivel > 0,
    })),
  };
}
