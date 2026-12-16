import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  categoriaRespostaSchema,
  listaMovimentacoesRespostaSchema,
  listaProdutosRespostaSchema,
  opcaoRespostaSchema,
  produtoLojaRespostaSchema,
  produtoPainelRespostaSchema,
  variacaoPainelRespostaSchema,
  type OpcaoResposta,
  type ProdutoPainelResposta,
} from '@ecommerce/contratos';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { z } from 'zod';
import { BancoLoja } from '../../src/infra/banco/banco-loja.service.js';
import { SEMENTE } from '../../src/infra/banco/semente/dados.js';
import { ContextoRequisicao } from '../../src/infra/contexto/contexto.js';
import { EstoqueService } from '../../src/modules/catalogo/estoque.service.js';
import { ProdutosService } from '../../src/modules/catalogo/produtos.service.js';
import { comoLojista, criarApp } from '../apoio/app.js';
import { naLoja } from '../apoio/banco.js';

// Critérios de aceite de docs/modulos/produtos.md e isolamento das escritas do catálogo.
const A = SEMENTE.lojas.aurora.id;
const B = SEMENTE.lojas.brisa.id;
const donoA = SEMENTE.lojistas.donoAurora.id;
const donoB = SEMENTE.lojistas.donoBrisa.id;
const operadorA = SEMENTE.lojistas.operadorAurora.id;

const MEDIDAS = { pesoG: 450, alturaMm: 40, larguraMm: 280, comprimentoMm: 350 };

let app: NestFastifyApplication;
let poolApp: pg.Pool;
let tamanhoA: OpcaoResposta;
let corA: OpcaoResposta;
let corB: OpcaoResposta;

function sufixo() {
  return randomUUID().slice(0, 8);
}

async function pedir(
  metodo: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  payload?: Record<string, unknown>,
  headers: Record<string, string> = comoLojista(donoA, A),
) {
  return app.inject({ method: metodo, url, headers, ...(payload !== undefined && { payload }) });
}

async function criarProduto(
  corpo: Record<string, unknown>,
  headers?: Record<string, string>,
): Promise<ProdutoPainelResposta> {
  const resposta = await pedir('POST', '/painel/produtos', corpo, headers);
  expect(resposta.statusCode, resposta.body).toBe(201);
  return produtoPainelRespostaSchema.parse(resposta.json());
}

async function criarOpcao(nome: string, valores: string[], headers?: Record<string, string>) {
  const resposta = await pedir(
    'POST',
    '/painel/opcoes',
    { nome: `${nome} ${sufixo()}`, valores: valores.map((valor, ordem) => ({ valor, ordem })) },
    headers,
  );
  expect(resposta.statusCode, resposta.body).toBe(201);
  return opcaoRespostaSchema.parse(resposta.json());
}

/** Executa no contexto de uma requisição da loja (para chamar serviços sem rota). */
function naLojaDoContexto<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
  return app
    .get(ContextoRequisicao)
    .executar(
      { requestId: `teste-${sufixo()}`, tenantId, ator: { tipo: 'sistema', id: null }, ip: null },
      fn,
    );
}

beforeAll(async () => {
  app = await criarApp();
  poolApp = new pg.Pool({ connectionString: inject('bancoE2E').urlApp, max: 4 });
  tamanhoA = await criarOpcao('Tamanho', ['P', 'M', 'G']);
  corA = await criarOpcao('Cor', ['Azul', 'Preto']);
  corB = await criarOpcao('Cor', ['Verde'], comoLojista(donoB, B));
});

afterAll(async () => {
  await app?.close();
  await poolApp?.end();
});

describe('catálogo: cadastro', () => {
  it('produto sem opções é salvo com a variação "Única", em rascunho, com evento no outbox', async () => {
    const produto = await criarProduto({ nome: 'Camiseta Lisa' });
    expect(produto.status).toBe('rascunho');
    expect(produto.variacoes).toHaveLength(1);
    expect(produto.variacoes[0]).toMatchObject({ valores: [], precoCentavos: 0, ativa: true });
    expect(produto.slug).toMatch(/^camiseta-lisa(-\d+)?$/);

    const eventos = await naLoja(poolApp, A, async (c) =>
      (
        await c.query('select tipo from outbox_eventos where agregado_id = $1', [produto.id])
      ).rows.map((r: { tipo: string }) => r.tipo),
    );
    expect(eventos).toEqual(['produto.criado']);
  });

  it('publicar variação sem peso ou dimensões é recusado (422), com o que falta', async () => {
    const resposta = await pedir('POST', '/painel/produtos', {
      nome: 'Bermuda',
      status: 'ativo',
      variacoes: [{ precoCentavos: 8990 }],
    });
    expect(resposta.statusCode).toBe(422);
    expect(z.object({ pendencias: z.array(z.string()) }).parse(resposta.json())).toMatchObject({
      pendencias: expect.arrayContaining(['peso', 'dimensoes']) as string[],
    });
  });

  it('produto sem NCM é publicado, com aviso das pendências fiscais', async () => {
    const produto = await criarProduto({
      nome: 'Vestido Midi',
      status: 'ativo',
      origem: '0',
      variacoes: [{ precoCentavos: 19990, estoqueInicial: 3, ...MEDIDAS }],
    });
    expect(produto.status).toBe('ativo');
    expect(produto.pendenciasFiscais).toEqual(['ncm', 'cfop', 'cst_csosn']);
    expect(produto.variacoes[0]!.estoque).toEqual({ disponivel: 3, reservado: 0 });
  });

  it('matriz Tamanho × Cor cria 6 variações, aposenta a "Única" e é idempotente', async () => {
    const produto = await criarProduto({ nome: 'Calça Jeans' });
    const corpo = {
      opcoes: [
        { opcaoId: tamanhoA.id, valorIds: tamanhoA.valores.map((v) => v.id) },
        { opcaoId: corA.id, valorIds: corA.valores.map((v) => v.id) },
      ],
      padrao: { precoCentavos: 15990, ...MEDIDAS },
    };
    const primeira = await pedir('POST', `/painel/produtos/${produto.id}/variacoes/matriz`, corpo);
    expect(primeira.statusCode, primeira.body).toBe(200);
    const comMatriz = produtoPainelRespostaSchema.parse(primeira.json());
    expect(comMatriz.variacoes).toHaveLength(6);
    expect(comMatriz.variacoes.every((v) => v.valores.length === 2)).toBe(true);
    expect(new Set(comMatriz.variacoes.map((v) => v.sku)).size).toBe(6);
    expect(comMatriz.variacoes[0]!.sku).toMatch(/^CALCAJEANS/);

    const segunda = produtoPainelRespostaSchema.parse(
      (await pedir('POST', `/painel/produtos/${produto.id}/variacoes/matriz`, corpo)).json(),
    );
    expect(segunda.variacoes.map((v) => v.id).sort()).toEqual(
      comMatriz.variacoes.map((v) => v.id).sort(),
    );

    // Agora completa: publica.
    const publicado = await pedir('PATCH', `/painel/produtos/${produto.id}`, { status: 'ativo' });
    expect(publicado.statusCode, publicado.body).toBe(200);
    expect(publicado.json()).toMatchObject({ status: 'ativo', precoAPartirDeCentavos: 15990 });
  });

  it('valor de outra opção ou de outra loja na matriz é recusado (422)', async () => {
    const produto = await criarProduto({ nome: 'Saia' });
    for (const opcoes of [
      [{ opcaoId: tamanhoA.id, valorIds: [corA.valores[0]!.id] }],
      [{ opcaoId: corA.id, valorIds: [corB.valores[0]!.id] }],
    ]) {
      const resposta = await pedir('POST', `/painel/produtos/${produto.id}/variacoes/matriz`, {
        opcoes,
      });
      expect(resposta.statusCode).toBe(422);
    }
  });

  it('variação de produto ativo não pode perder o peso (422)', async () => {
    const produto = await criarProduto({
      nome: 'Regata',
      status: 'ativo',
      variacoes: [{ precoCentavos: 4990, ...MEDIDAS }],
    });
    const resposta = await pedir('PATCH', `/painel/variacoes/${produto.variacoes[0]!.id}`, {
      pesoG: null,
    });
    expect(resposta.statusCode).toBe(422);
  });

  it('SKU repetido na loja responde 409', async () => {
    const sku = `DUP-${sufixo()}`.toUpperCase();
    await criarProduto({ nome: 'Meia', variacoes: [{ precoCentavos: 1990, sku }] });
    const resposta = await pedir('POST', '/painel/produtos', {
      nome: 'Meia 2',
      variacoes: [{ precoCentavos: 1990, sku }],
    });
    expect(resposta.statusCode).toBe(409);
  });

  it('mudar o slug mantém o endereço antigo com redirecionamento (301 na vitrine)', async () => {
    const produto = await criarProduto({
      nome: `Jaqueta ${sufixo()}`,
      status: 'ativo',
      variacoes: [{ precoCentavos: 29990, custoCentavos: 12000, ...MEDIDAS }],
    });
    const novo = `jaqueta-couro-${sufixo()}`;
    const resposta = await pedir('PATCH', `/painel/produtos/${produto.id}`, { slug: novo });
    expect(resposta.statusCode, resposta.body).toBe(200);

    const servico = app.get(ProdutosService);
    await naLojaDoContexto(A, async () => {
      expect(await servico.buscarAtivoPorSlug(produto.slug)).toEqual({ redirecionarPara: novo });
      const atual = await servico.buscarAtivoPorSlug(novo);
      expect(atual).toHaveProperty('produto');
      const loja = produtoLojaRespostaSchema.parse((atual as { produto: unknown }).produto);
      expect(JSON.stringify(loja)).not.toMatch(/custo|reservado|ncm|pendencias|"status"/);
    });
    // Na loja B, nem o slug nem o redirecionamento existem.
    await naLojaDoContexto(B, async () => {
      expect(await servico.buscarAtivoPorSlug(novo)).toBeNull();
      expect(await servico.buscarAtivoPorSlug(produto.slug)).toBeNull();
    });
  });

  it('arquivar é idempotente e some da listagem padrão', async () => {
    const produto = await criarProduto({ nome: `Boné ${sufixo()}` });
    for (let i = 0; i < 2; i++) {
      const resposta = await pedir('POST', `/painel/produtos/${produto.id}/arquivar`);
      expect(resposta.statusCode).toBe(200);
      expect(resposta.json()).toMatchObject({ status: 'arquivado' });
    }
    const lista = listaProdutosRespostaSchema.parse(
      (await pedir('GET', `/painel/produtos?q=${encodeURIComponent(produto.nome)}`)).json(),
    );
    expect(lista.itens.map((p) => p.id)).not.toContain(produto.id);
    const eventos = await naLoja(
      poolApp,
      A,
      async (c) =>
        (
          await c.query(
            "select 1 from outbox_eventos where agregado_id = $1 and tipo = 'produto.arquivado'",
            [produto.id],
          )
        ).rowCount,
    );
    expect(eventos).toBe(1);
  });
});

describe('catálogo: busca', () => {
  it('encontra sem acento, por parte do nome e por SKU exato', async () => {
    const marca = `Marca${sufixo()}`;
    const produto = await criarProduto({
      nome: 'Calça Pantalona Algodão',
      marca,
      variacoes: [{ precoCentavos: 12990, sku: `PANT-${sufixo()}` }],
    });
    for (const q of [
      'calca pantalona',
      'ALGODAO',
      marca.toLowerCase(),
      produto.variacoes[0]!.sku.toLowerCase(),
    ]) {
      const lista = listaProdutosRespostaSchema.parse(
        (await pedir('GET', `/painel/produtos?q=${encodeURIComponent(q)}`)).json(),
      );
      expect(
        lista.itens.map((p) => p.id),
        q,
      ).toContain(produto.id);
    }
  });

  it('caracteres de LIKE no termo não viram curinga', async () => {
    const lista = listaProdutosRespostaSchema.parse(
      (await pedir('GET', `/painel/produtos?q=${encodeURIComponent('%')}`)).json(),
    );
    expect(lista.total).toBe(0);
  });

  it('a loja B não encontra produtos da A', async () => {
    const produto = await criarProduto({ nome: `Exclusivo Aurora ${sufixo()}` });
    const lista = listaProdutosRespostaSchema.parse(
      (
        await pedir(
          'GET',
          `/painel/produtos?q=${encodeURIComponent(produto.nome)}`,
          undefined,
          comoLojista(donoB, B),
        )
      ).json(),
    );
    expect(lista.total).toBe(0);
  });
});

describe('catálogo: estoque', () => {
  it('ajuste absoluto gera uma movimentação; repetir não gera outra', async () => {
    const produto = await criarProduto({ nome: 'Lenço', variacoes: [{ precoCentavos: 2990 }] });
    const variacao = produto.variacoes[0]!.id;
    for (let i = 0; i < 2; i++) {
      const resposta = await pedir('PUT', `/painel/estoque/${variacao}`, {
        disponivel: 7,
        motivo: 'contagem',
      });
      expect(resposta.statusCode, resposta.body).toBe(200);
      const corpo = z.object({ movimentacao: z.unknown() }).parse(resposta.json());
      expect(corpo.movimentacao === null).toBe(i === 1);
    }
    const historico = listaMovimentacoesRespostaSchema.parse(
      (await pedir('GET', `/painel/estoque/${variacao}/movimentacoes`)).json(),
    );
    expect(historico.itens).toHaveLength(1);
    expect(historico.itens[0]).toMatchObject({ tipo: 'ajuste', quantidade: 7, saldoApos: 7 });
  });

  it('saldo que mudou desde a leitura responde 409', async () => {
    const produto = await criarProduto({
      nome: 'Cinto',
      variacoes: [{ precoCentavos: 4990, estoqueInicial: 2 }],
    });
    const resposta = await pedir('PUT', `/painel/estoque/${produto.variacoes[0]!.id}`, {
      disponivel: 5,
      disponivelEsperado: 3,
    });
    expect(resposta.statusCode).toBe(409);
  });

  it('edição em massa de preço e saldo', async () => {
    const produto = await criarProduto({
      nome: 'Top',
      variacoes: [
        { precoCentavos: 3990 },
        { precoCentavos: 3990, sku: `TOP-${sufixo()}`, valorIds: [corA.valores[0]!.id] },
      ],
    });
    const [v1, v2] = produto.variacoes;
    const resposta = await pedir('PATCH', '/painel/produtos/variacoes/massa', {
      itens: [
        { variacaoId: v1!.id, precoCentavos: 4590, disponivel: 4 },
        { variacaoId: v2!.id, precoPromocionalCentavos: 2990 },
      ],
    });
    expect(resposta.statusCode, resposta.body).toBe(200);
    const porId = new Map(
      z
        .array(variacaoPainelRespostaSchema)
        .parse(resposta.json())
        .map((v) => [v.id, v]),
    );
    expect(porId.get(v1!.id)).toMatchObject({ precoCentavos: 4590, estoque: { disponivel: 4 } });
    expect(porId.get(v2!.id)).toMatchObject({ precoPromocionalCentavos: 2990 });
  });

  it('duas reservas simultâneas nunca passam do saldo', async () => {
    const produto = await criarProduto({
      nome: 'Óculos',
      variacoes: [{ precoCentavos: 9990, estoqueInicial: 1 }],
    });
    const variacao = produto.variacoes[0]!.id;
    const banco = app.get(BancoLoja);
    const estoque = app.get(EstoqueService);
    const resultados = await naLojaDoContexto(A, () =>
      Promise.all(
        [1, 2, 3].map(() =>
          banco.transacao((tx) => estoque.reservar(tx, A, variacao, 1, randomUUID())),
        ),
      ),
    );
    expect(resultados.filter(Boolean)).toHaveLength(1);
    const saldo = await naLoja(
      poolApp,
      A,
      async (c) =>
        (
          await c.query<{ disponivel: number; reservado: number }>(
            'select disponivel, reservado from estoque_saldos where variacao_id = $1',
            [variacao],
          )
        ).rows[0],
    );
    expect(saldo).toEqual({ disponivel: 0, reservado: 1 });
  });
});

describe('catálogo: isolamento das escritas entre A e B', () => {
  it('a loja A não lê, edita, arquiva nem ajusta estoque de produto da B (404)', async () => {
    const deB = await criarProduto(
      { nome: 'Produto da Brisa', variacoes: [{ precoCentavos: 1000 }] },
      comoLojista(donoB, B),
    );
    const variacaoB = deB.variacoes[0]!.id;
    const tentativas = [
      await pedir('GET', `/painel/produtos/${deB.id}`),
      await pedir('PATCH', `/painel/produtos/${deB.id}`, { nome: 'Invadido' }),
      await pedir('POST', `/painel/produtos/${deB.id}/arquivar`),
      await pedir('POST', `/painel/produtos/${deB.id}/variacoes/matriz`, {
        opcoes: [{ opcaoId: corA.id, valorIds: [corA.valores[0]!.id] }],
      }),
      await pedir('PATCH', `/painel/variacoes/${variacaoB}`, { precoCentavos: 1 }),
      await pedir('PATCH', '/painel/produtos/variacoes/massa', {
        itens: [{ variacaoId: variacaoB, disponivel: 0 }],
      }),
      await pedir('PUT', `/painel/estoque/${variacaoB}`, { disponivel: 0 }),
      await pedir('GET', `/painel/estoque/${variacaoB}/movimentacoes`),
      await pedir('GET', `/painel/produtos/${deB.id}/estoque`),
      await pedir('PATCH', `/painel/opcoes/${corB.id}`, { nome: 'Invadida' }),
      await pedir('DELETE', `/painel/opcoes/${corB.id}/valores/${corB.valores[0]!.id}`),
    ];
    for (const resposta of tentativas) {
      expect(resposta.statusCode, resposta.body).toBe(404);
      expect(resposta.body).not.toContain('Brisa');
    }
    // Nada mudou na B.
    const intacto = produtoPainelRespostaSchema.parse(
      (await pedir('GET', `/painel/produtos/${deB.id}`, undefined, comoLojista(donoB, B))).json(),
    );
    expect(intacto).toMatchObject({ nome: 'Produto da Brisa', status: 'rascunho' });
    expect(intacto.variacoes[0]).toMatchObject({ precoCentavos: 1000 });
  });

  it('a loja A não liga categoria nem valor de opção da B (422)', async () => {
    const categoriaB = await pedir(
      'POST',
      '/painel/categorias',
      { nome: `Cat ${sufixo()}` },
      comoLojista(donoB, B),
    );
    expect(categoriaB.statusCode).toBe(201);
    const comCategoria = await pedir('POST', '/painel/produtos', {
      nome: 'Tentativa',
      categoriaIds: [categoriaRespostaSchema.parse(categoriaB.json()).id],
    });
    expect(comCategoria.statusCode).toBe(422);
    const comValor = await pedir('POST', '/painel/produtos', {
      nome: 'Tentativa',
      variacoes: [{ precoCentavos: 100, valorIds: [corB.valores[0]!.id] }],
    });
    expect(comValor.statusCode).toBe(422);
  });
});

describe('catálogo: opções e categorias', () => {
  it('valor de opção em uso não pode ser apagado (409)', async () => {
    const cor = await criarOpcao('Cor', ['Rosa']);
    await criarProduto({
      nome: 'Blusa',
      variacoes: [{ precoCentavos: 5990, valorIds: [cor.valores[0]!.id] }],
    });
    expect(
      (await pedir('DELETE', `/painel/opcoes/${cor.id}/valores/${cor.valores[0]!.id}`)).statusCode,
    ).toBe(409);
    expect((await pedir('DELETE', `/painel/opcoes/${cor.id}`)).statusCode).toBe(409);
  });

  it('categoria não fica dentro de uma descendente (422)', async () => {
    const pai = categoriaRespostaSchema.parse(
      (await pedir('POST', '/painel/categorias', { nome: `Roupas ${sufixo()}` })).json(),
    );
    const filha = categoriaRespostaSchema.parse(
      (
        await pedir('POST', '/painel/categorias', {
          nome: `Calças ${sufixo()}`,
          categoriaPaiId: pai.id,
        })
      ).json(),
    );
    const resposta = await pedir('PATCH', `/painel/categorias/${pai.id}`, {
      categoriaPaiId: filha.id,
    });
    expect(resposta.statusCode).toBe(422);
  });

  it('operador edita o catálogo (permissão do papel)', async () => {
    const resposta = await pedir(
      'POST',
      '/painel/produtos',
      { nome: 'Do Operador' },
      comoLojista(operadorA, A),
    );
    expect(resposta.statusCode).toBe(201);
  });
});
