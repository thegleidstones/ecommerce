import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  listaCategoriasVitrineRespostaSchema,
  listaProdutosVitrineRespostaSchema,
  produtoPainelRespostaSchema,
  produtoVitrineRespostaSchema,
  type ProdutoPainelResposta,
} from '@ecommerce/contratos';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SEMENTE } from '../../src/infra/banco/semente/dados.js';
import { comoLojista, criarApp } from '../apoio/app.js';
import { comoVitrine, hostDaLoja } from '../apoio/vitrine.js';

// Catálogo na vitrine (decisão 0005, fatia 2): só o que é público e só da loja do Host.
// A semente tem na Aurora: vestido e calça ativos (calça em promoção) e blusa em rascunho;
// na Brisa: colar e bolsa ativos. Outros arquivos criam produtos na mesma base, então os testes
// conferem presença e ausência, nunca a lista exata.
const { aurora, brisa } = SEMENTE.lojas;
const AURORA = hostDaLoja(aurora.subdominio);
const BRISA = hostDaLoja(brisa.subdominio);
const MEDIDAS = { pesoG: 450, alturaMm: 40, larguraMm: 280, comprimentoMm: 350 };
const CAMPOS_INTERNOS = /custo|reservado|disponivel"|ncm|cfop|cst|pendencias|"status"|"ativa"/i;

let app: NestFastifyApplication;

function vitrine(host: string, caminho: string) {
  return app.inject({ method: 'GET', url: caminho, headers: comoVitrine(host, 'GET', caminho) });
}

async function listar(host: string, query = '') {
  const resposta = await vitrine(host, `/vitrine/produtos${query}`);
  expect(resposta.statusCode, resposta.body).toBe(200);
  return listaProdutosVitrineRespostaSchema.parse(resposta.json());
}

/**
 * Todas as páginas da listagem (48 por vez). O banco e2e é compartilhado entre os arquivos, que
 * criam produtos ativos nas lojas da semente: uma página só pode não ter os produtos da semente.
 */
async function listarTudo(host: string, filtro = '') {
  const itens: Awaited<ReturnType<typeof listar>>['itens'] = [];
  for (let pagina = 1; pagina <= 500; pagina++) {
    const lote = (await listar(host, `?porPagina=48&pagina=${pagina}${filtro}`)).itens;
    itens.push(...lote);
    if (lote.length < 48) break;
  }
  return itens;
}

async function criarNaAurora(corpo: Record<string, unknown>): Promise<ProdutoPainelResposta> {
  const resposta = await app.inject({
    method: 'POST',
    url: '/painel/produtos',
    headers: comoLojista(SEMENTE.lojistas.donoAurora.id, aurora.id),
    payload: corpo,
  });
  expect(resposta.statusCode, resposta.body).toBe(201);
  return produtoPainelRespostaSchema.parse(resposta.json());
}

beforeAll(async () => {
  app = await criarApp();
});

afterAll(async () => {
  await app?.close();
});

describe('vitrine: listagem de produtos', () => {
  it('lista só produtos ativos da própria loja, sem campos internos', async () => {
    const resposta = await vitrine(AURORA, '/vitrine/produtos?porPagina=48');
    expect(resposta.body).not.toMatch(CAMPOS_INTERNOS);
    listaProdutosVitrineRespostaSchema.parse(resposta.json());
    const slugs = (await listarTudo(AURORA)).map((p) => p.slug);
    expect(slugs).toEqual(expect.arrayContaining(['vestido-midi-floral', 'calca-jeans-reta']));
    expect(slugs).not.toContain('blusa-de-linho');
    expect(slugs).not.toContain('colar-ponto-de-luz');

    const slugsBrisa = (await listarTudo(BRISA)).map((p) => p.slug);
    expect(slugsBrisa).toEqual(expect.arrayContaining(['colar-ponto-de-luz']));
    expect(slugsBrisa).not.toContain('vestido-midi-floral');
  });

  it('preço "a partir de" com o preço cheio só em promoção, e se há estoque', async () => {
    const itens = await listarTudo(AURORA);
    const calca = itens.find((p) => p.slug === 'calca-jeans-reta')!;
    const vestido = itens.find((p) => p.slug === 'vestido-midi-floral')!;
    expect(calca).toMatchObject({
      precoAPartirDeCentavos: 13990,
      precoCheioCentavos: 15990,
      emEstoque: true,
    });
    expect(vestido).toMatchObject({ precoAPartirDeCentavos: 18990, precoCheioCentavos: null });
  });

  it('produto sem saldo aparece como fora de estoque (sem dizer o saldo)', async () => {
    const produto = await criarNaAurora({
      nome: `Saia ${randomUUID().slice(0, 8)}`,
      status: 'ativo',
      variacoes: [{ precoCentavos: 7990, custoCentavos: 3000, estoqueInicial: 0, ...MEDIDAS }],
    });
    const item = (await listar(AURORA, '?porPagina=48&ordem=recentes')).itens.find(
      (p) => p.id === produto.id,
    );
    expect(item).toMatchObject({ emEstoque: false, imagem: null });
  });

  it('categoria inclui as subcategorias; categoria de outra loja ou inexistente: 404', async () => {
    const roupas = (await listarTudo(AURORA, '&categoria=roupas')).map((p) => p.slug);
    expect(roupas).toEqual(expect.arrayContaining(['vestido-midi-floral', 'calca-jeans-reta']));
    const vestidos = (await listar(AURORA, '?categoria=vestidos')).itens.map((p) => p.slug);
    expect(vestidos).toContain('vestido-midi-floral');
    expect(vestidos).not.toContain('calca-jeans-reta');

    expect((await vitrine(AURORA, '/vitrine/produtos?categoria=bijuterias')).statusCode).toBe(404);
    expect((await vitrine(AURORA, '/vitrine/produtos?categoria=nao-existe')).statusCode).toBe(404);
  });

  it('ordena por preço nos dois sentidos', async () => {
    const precos = (ordem: string) =>
      listar(AURORA, `?ordem=${ordem}&porPagina=48`).then((l) =>
        l.itens.map((p) => p.precoAPartirDeCentavos!),
      );
    const crescente = await precos('menor_preco');
    expect(crescente).toEqual([...crescente].sort((a, b) => a - b));
    const decrescente = await precos('maior_preco');
    expect(decrescente).toEqual([...decrescente].sort((a, b) => b - a));
  });

  it('consulta inválida: 400', async () => {
    for (const query of [
      '?porPagina=49',
      '?pagina=0',
      '?pagina=501',
      '?ordem=x',
      '?categoria=a%20b',
    ]) {
      expect((await vitrine(AURORA, `/vitrine/produtos${query}`)).statusCode, query).toBe(400);
    }
  });
});

describe('vitrine: produto', () => {
  it('detalhe com variações ativas e disponibilidade, sem campos internos', async () => {
    const resposta = await vitrine(AURORA, '/vitrine/produtos/vestido-midi-floral');
    expect(resposta.statusCode).toBe(200);
    expect(resposta.body).not.toMatch(CAMPOS_INTERNOS);
    const corpo = produtoVitrineRespostaSchema.parse(resposta.json());
    if (corpo.tipo !== 'produto') throw new Error('esperava o produto');
    expect(corpo.produto.variacoes).toHaveLength(6);
    expect(corpo.produto.variacoes.every((v) => v.emEstoque)).toBe(true);
  });

  it('rascunho, inexistente ou de outra loja: 404', async () => {
    for (const [host, slug] of [
      [AURORA, 'blusa-de-linho'],
      [AURORA, 'nao-existe'],
      [AURORA, 'colar-ponto-de-luz'],
      [BRISA, 'vestido-midi-floral'],
    ] as const) {
      expect((await vitrine(host, `/vitrine/produtos/${slug}`)).statusCode, slug).toBe(404);
    }
  });

  it('slug antigo devolve o atual, só na própria loja', async () => {
    const produto = await criarNaAurora({
      nome: `Jaqueta ${randomUUID().slice(0, 8)}`,
      status: 'ativo',
      variacoes: [{ precoCentavos: 29990, ...MEDIDAS }],
    });
    const novo = `jaqueta-nova-${randomUUID().slice(0, 8)}`;
    const troca = await app.inject({
      method: 'PATCH',
      url: `/painel/produtos/${produto.id}`,
      headers: comoLojista(SEMENTE.lojistas.donoAurora.id, aurora.id),
      payload: { slug: novo },
    });
    expect(troca.statusCode, troca.body).toBe(200);

    const antigo = await vitrine(AURORA, `/vitrine/produtos/${produto.slug}`);
    expect(antigo.json()).toEqual({ tipo: 'redirecionamento', slug: novo });
    expect((await vitrine(BRISA, `/vitrine/produtos/${produto.slug}`)).statusCode).toBe(404);
  });

  it('slug inválido: 400', async () => {
    expect((await vitrine(AURORA, '/vitrine/produtos/N%C3%A3o%20Vale')).statusCode).toBe(400);
  });
});

describe('vitrine: categorias', () => {
  it('só as categorias da própria loja', async () => {
    const lista = listaCategoriasVitrineRespostaSchema.parse(
      (await vitrine(AURORA, '/vitrine/categorias')).json(),
    );
    const slugs = lista.itens.map((c) => c.slug);
    expect(slugs).toEqual(expect.arrayContaining(['roupas', 'vestidos', 'calcas']));
    expect(slugs).not.toContain('bijuterias');
    const vestidos = lista.itens.find((c) => c.slug === 'vestidos')!;
    expect(vestidos.categoriaPaiId).toBe(lista.itens.find((c) => c.slug === 'roupas')!.id);
  });
});
