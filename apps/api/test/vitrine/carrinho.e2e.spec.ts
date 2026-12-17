import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  carrinhoVitrineSchema,
  MAX_LINHAS_CARRINHO,
  MAX_UNIDADES_LINHA,
  produtoPainelRespostaSchema,
  type CarrinhoVitrine,
  type ProdutoPainelResposta,
} from '@ecommerce/contratos';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SEMENTE } from '../../src/infra/banco/semente/dados.js';
import { comoLojista, criarApp } from '../apoio/app.js';
import { comoVitrine, hostDaLoja, ipAleatorio } from '../apoio/vitrine.js';

// Carrinho da vitrine (etapa 4a, fatia 5): Redis da API, chave pela loja do Host, só o servidor
// da loja chama (assinatura com corpo e token).
const { aurora, brisa } = SEMENTE.lojas;
const AURORA = hostDaLoja(aurora.subdominio);
const BRISA = hostDaLoja(brisa.subdominio);
const MEDIDAS = { pesoG: 450, alturaMm: 40, larguraMm: 280, comprimentoMm: 350 };
const CAMPOS_INTERNOS = /custo|reservado|"disponivel":\d|ncm|cfop|"status"|"ativa"/i;

let app: NestFastifyApplication;
let redis: Redis;

const novoToken = () => randomBytes(32).toString('base64url');

interface Chamada {
  host?: string;
  token?: string;
  ip?: string;
}

function carrinho(
  metodo: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  caminho: string,
  corpo: unknown,
  { host = AURORA, token, ip = ipAleatorio() }: Chamada = {},
) {
  const texto = corpo === undefined ? undefined : JSON.stringify(corpo);
  return app.inject({
    method: metodo,
    url: caminho,
    headers: {
      ...comoVitrine(host, metodo, caminho, { corpo: texto, carrinho: token, ip }),
      ...(texto ? { 'content-type': 'application/json' } : {}),
    },
    ...(texto ? { payload: texto } : {}),
  });
}

const ler = (chamada: Chamada) => carrinho('GET', '/vitrine/carrinho', undefined, chamada);
const adicionar = (variacaoId: string, quantidade: number, chamada: Chamada) =>
  carrinho('POST', '/vitrine/carrinho/itens', { variacaoId, quantidade }, chamada);
const alterar = (variacaoId: string, quantidade: number, chamada: Chamada) =>
  carrinho('PATCH', `/vitrine/carrinho/itens/${variacaoId}`, { quantidade }, chamada);
const remover = (variacaoId: string, chamada: Chamada) =>
  carrinho('DELETE', `/vitrine/carrinho/itens/${variacaoId}`, undefined, chamada);

function corpoCarrinho(resposta: { statusCode: number; body: string; json: () => unknown }) {
  expect(resposta.statusCode, resposta.body).toBe(200);
  expect(resposta.body).not.toMatch(CAMPOS_INTERNOS);
  return carrinhoVitrineSchema.parse(resposta.json());
}

async function criarProduto(
  lojaId: string,
  donoId: string,
  variacao: { precoCentavos: number; estoqueInicial: number },
): Promise<ProdutoPainelResposta> {
  const resposta = await app.inject({
    method: 'POST',
    url: '/painel/produtos',
    headers: comoLojista(donoId, lojaId),
    payload: {
      nome: `Carrinho ${randomUUID().slice(0, 8)}`,
      status: 'ativo',
      variacoes: [{ custoCentavos: 1000, ...MEDIDAS, ...variacao }],
    },
  });
  expect(resposta.statusCode, resposta.body).toBe(201);
  return produtoPainelRespostaSchema.parse(resposta.json());
}

const naAurora = (variacao = { precoCentavos: 5990, estoqueInicial: 5 }) =>
  criarProduto(aurora.id, SEMENTE.lojistas.donoAurora.id, variacao);
const naBrisa = () =>
  criarProduto(brisa.id, SEMENTE.lojistas.donoBrisa.id, { precoCentavos: 3990, estoqueInicial: 5 });

function painelAurora(metodo: 'PATCH' | 'POST', url: string, payload?: unknown) {
  return app.inject({
    method: metodo,
    url,
    headers: comoLojista(SEMENTE.lojistas.donoAurora.id, aurora.id),
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

beforeAll(async () => {
  app = await criarApp();
  redis = new Redis(process.env.REDIS_URL!);
});

afterAll(async () => {
  await app?.close();
  redis?.disconnect();
});

describe('vitrine: carrinho', () => {
  it('sem token: carrinho vazio; escrever sem token: 400', async () => {
    expect(corpoCarrinho(await ler({}))).toEqual({
      itens: [],
      subtotalCentavos: 0,
      totalUnidades: 0,
    });
    const produto = await naAurora();
    expect((await adicionar(produto.variacoes[0]!.id, 1, {})).statusCode).toBe(400);
  });

  it('adiciona, soma, altera e remove; preço e nome vêm do banco', async () => {
    const token = novoToken();
    const produto = await naAurora();
    const variacaoId = produto.variacoes[0]!.id;

    let atual: CarrinhoVitrine = corpoCarrinho(await adicionar(variacaoId, 2, { token }));
    expect(atual.itens).toHaveLength(1);
    expect(atual.itens[0]).toMatchObject({
      variacaoId,
      produto: { id: produto.id, nome: produto.nome, slug: produto.slug },
      precoCentavos: 5990,
      quantidade: 2,
      disponivel: true,
      avisos: [],
    });
    expect(atual).toMatchObject({ subtotalCentavos: 11980, totalUnidades: 2 });

    atual = corpoCarrinho(await adicionar(variacaoId, 1, { token }));
    expect(atual.itens[0]!.quantidade).toBe(3);

    atual = corpoCarrinho(await alterar(variacaoId, 1, { token }));
    expect(atual).toMatchObject({ subtotalCentavos: 5990, totalUnidades: 1 });

    expect(corpoCarrinho(await ler({ token })).itens).toHaveLength(1);
    atual = corpoCarrinho(await remover(variacaoId, { token }));
    expect(atual.itens).toEqual([]);
    expect((await alterar(variacaoId, 2, { token })).statusCode).toBe(404);
  });

  it('teto de unidades por linha e de linhas por carrinho', async () => {
    const token = novoToken();
    const produto = await naAurora({ precoCentavos: 1990, estoqueInicial: 100 });
    const variacaoId = produto.variacoes[0]!.id;
    corpoCarrinho(await adicionar(variacaoId, MAX_UNIDADES_LINHA, { token }));
    const somado = corpoCarrinho(await adicionar(variacaoId, 5, { token }));
    expect(somado.itens[0]!.quantidade).toBe(MAX_UNIDADES_LINHA);
    expect((await adicionar(variacaoId, MAX_UNIDADES_LINHA + 1, { token })).statusCode).toBe(400);
    expect((await alterar(variacaoId, MAX_UNIDADES_LINHA + 1, { token })).statusCode).toBe(400);

    // Enche o carrinho direto no Redis (variações fictícias) até o teto de linhas.
    const outroToken = novoToken();
    const chave = `tenant:${aurora.id}:carrinho:${createHash('sha256').update(outroToken).digest('hex')}`;
    const campos: string[] = [];
    for (let i = 0; i < MAX_LINHAS_CARRINHO; i++) campos.push(randomUUID(), `1|100|${i}`);
    await redis.hset(chave, ...campos);
    await redis.pexpire(chave, 60_000);
    expect((await adicionar(variacaoId, 1, { token: outroToken })).statusCode).toBe(409);
    // Na leitura, as linhas sem variação na loja saem do carrinho.
    expect(corpoCarrinho(await ler({ token: outroToken })).itens).toEqual([]);
    expect(await redis.hlen(chave)).toBe(0);
  });

  it('guarda só o resumo do token, com a loja na chave; 24 h até a primeira leitura, depois 7 dias', async () => {
    const token = novoToken();
    const produto = await naAurora();
    corpoCarrinho(await adicionar(produto.variacoes[0]!.id, 1, { token }));
    const resumo = createHash('sha256').update(token).digest('hex');
    expect(await redis.exists(`tenant:${aurora.id}:carrinho:${resumo}`)).toBe(1);
    expect(await redis.keys(`*${token}*`)).toEqual([]);
    // Carrinho novo vale 24 h; a leitura pela loja estende para 7 dias.
    const chave = `tenant:${aurora.id}:carrinho:${resumo}`;
    expect(await redis.pttl(chave)).toBeLessThanOrEqual(24 * 3600_000);
    corpoCarrinho(await ler({ token }));
    expect(await redis.pttl(chave)).toBeGreaterThan(6 * 24 * 3600_000);
  });

  it('esgotado: 409 ao adicionar; inativo, rascunho ou arquivado: 404', async () => {
    const token = novoToken();
    const esgotado = await naAurora({ precoCentavos: 2990, estoqueInicial: 0 });
    expect((await adicionar(esgotado.variacoes[0]!.id, 1, { token })).statusCode).toBe(409);

    const arquivado = await naAurora();
    expect(
      (await painelAurora('POST', `/painel/produtos/${arquivado.id}/arquivar`)).statusCode,
    ).toBe(200);
    expect((await adicionar(arquivado.variacoes[0]!.id, 1, { token })).statusCode).toBe(404);
    expect((await adicionar(randomUUID(), 1, { token })).statusCode).toBe(404);
  });

  it('item que deixou de estar à venda fica indisponível e sai do subtotal', async () => {
    const token = novoToken();
    const produto = await naAurora();
    const outro = await naAurora({ precoCentavos: 1000, estoqueInicial: 5 });
    corpoCarrinho(await adicionar(produto.variacoes[0]!.id, 1, { token }));
    corpoCarrinho(await adicionar(outro.variacoes[0]!.id, 1, { token }));
    expect((await painelAurora('POST', `/painel/produtos/${produto.id}/arquivar`)).statusCode).toBe(
      200,
    );
    const atual = corpoCarrinho(await ler({ token }));
    expect(atual.itens[0]).toMatchObject({ disponivel: false, avisos: ['indisponivel'] });
    expect(atual.subtotalCentavos).toBe(1000);
  });

  it('quantidade acima do saldo: indisponível, sem dizer o saldo', async () => {
    const token = novoToken();
    const produto = await naAurora({ precoCentavos: 1000, estoqueInicial: 2 });
    const atual = corpoCarrinho(await adicionar(produto.variacoes[0]!.id, 3, { token }));
    expect(atual.itens[0]).toMatchObject({ quantidade: 3, disponivel: false });
    expect(JSON.stringify(atual)).not.toMatch(/"disponivel":2|saldo/);
  });

  it('preço mudado depois de adicionar: aviso e subtotal pelo preço novo', async () => {
    const token = novoToken();
    const produto = await naAurora();
    const variacaoId = produto.variacoes[0]!.id;
    corpoCarrinho(await adicionar(variacaoId, 2, { token }));
    expect(
      (await painelAurora('PATCH', `/painel/variacoes/${variacaoId}`, { precoCentavos: 6990 }))
        .statusCode,
    ).toBe(200);
    const atual = corpoCarrinho(await ler({ token }));
    expect(atual.itens[0]).toMatchObject({ precoCentavos: 6990, avisos: ['preco_alterado'] });
    expect(atual.subtotalCentavos).toBe(13980);
  });

  it('corpo ou token trocados depois de assinar: 401', async () => {
    const token = novoToken();
    const produto = await naAurora();
    const caminho = '/vitrine/carrinho/itens';
    const assinado = JSON.stringify({ variacaoId: produto.variacoes[0]!.id, quantidade: 1 });
    const cabecalhos = comoVitrine(AURORA, 'POST', caminho, {
      corpo: assinado,
      carrinho: token,
      ip: ipAleatorio(),
    });
    const enviar = (payload: string, extras: Record<string, string> = {}) =>
      app.inject({
        method: 'POST',
        url: caminho,
        headers: { ...cabecalhos, ...extras, 'content-type': 'application/json' },
        payload,
        remoteAddress: ipAleatorio(),
      });
    const adulterado = JSON.stringify({ variacaoId: produto.variacoes[0]!.id, quantidade: 9 });
    expect((await enviar(adulterado)).statusCode).toBe(401);
    expect((await enviar(assinado, { 'x-vitrine-carrinho': novoToken() })).statusCode).toBe(401);
    // Mesmo conteúdo com outros bytes (espaço) também não confere: vale o corpo exato.
    expect((await enviar(assinado.replace(':', ': '))).statusCode).toBe(401);
    expect((await enviar(assinado)).statusCode).toBe(200);
    // A mesma escrita assinada não vale duas vezes (cópia da chamada na rede interna).
    expect((await enviar(assinado)).statusCode).toBe(401);
  });

  it('escrita sem assinatura: 401, mesmo com Origin de painel', async () => {
    const resposta = await app.inject({
      method: 'POST',
      url: '/vitrine/carrinho/itens',
      headers: { origin: 'http://painel.teste', 'content-type': 'application/json' },
      payload: JSON.stringify({ variacaoId: randomUUID(), quantidade: 1 }),
      remoteAddress: ipAleatorio(),
    });
    expect(resposta.statusCode).toBe(401);
  });

  it('escritas do painel sem Origin seguem recusadas (a exceção é só da vitrine)', async () => {
    const resposta = await app.inject({
      method: 'POST',
      url: '/painel/produtos',
      headers: { 'x-teste-ator': `lojista:${SEMENTE.lojistas.donoAurora.id}`, 'x-loja': aurora.id },
      payload: { nome: 'Sem origem' },
    });
    expect(resposta.statusCode).toBe(403);
  });

  it('limite de escritas por IP do cliente na loja: 429, e a leitura não conta', async () => {
    const ip = ipAleatorio();
    const produto = await naAurora({ precoCentavos: 1000, estoqueInicial: 100 });
    const variacaoId = produto.variacoes[0]!.id;
    // Vários carrinhos do mesmo IP (abaixo do teto por carrinho e do de carrinhos novos).
    const tokens = [novoToken(), novoToken(), novoToken()];
    let ultimo = 200;
    for (let i = 0; i < 130 && ultimo === 200; i++) {
      ultimo = (await adicionar(variacaoId, 1, { token: tokens[i % 3]!, ip })).statusCode;
    }
    expect(ultimo).toBe(429);
    expect((await ler({ token: tokens[0]!, ip })).statusCode).toBe(200);
    // Até 130 chamadas seguidas: com a suíte inteira em paralelo, passa dos 30 s padrão.
  }, 90_000);

  it('limite de escritas por carrinho, mesmo trocando de IP: 429', async () => {
    const token = novoToken();
    const produto = await naAurora({ precoCentavos: 1000, estoqueInicial: 100 });
    const variacaoId = produto.variacoes[0]!.id;
    corpoCarrinho(await adicionar(variacaoId, 1, { token }));
    let ultimo = 200;
    for (let i = 0; i < 70 && ultimo === 200; i++) {
      ultimo = (await alterar(variacaoId, 1 + (i % 5), { token })).statusCode;
    }
    expect(ultimo).toBe(429);
  });

  it('teto de carrinhos novos por IP: 429; sem IP do cliente, esse teto não trava a loja', async () => {
    const ip = ipAleatorio();
    const produto = await naAurora({ precoCentavos: 1000, estoqueInicial: 100 });
    const variacaoId = produto.variacoes[0]!.id;
    let ultimo = 200;
    for (let i = 0; i < 25 && ultimo === 200; i++) {
      ultimo = (await adicionar(variacaoId, 1, { token: novoToken(), ip })).statusCode;
    }
    expect(ultimo).toBe(429);
    for (let i = 0; i < 25; i++) {
      corpoCarrinho(await adicionar(variacaoId, 1, { token: novoToken(), ip: '0.0.0.0' }));
    }
  });

  it('IPv6: endereços da mesma rede /64 dividem o teto de carrinhos novos', async () => {
    const grupo = () => Math.floor(Math.random() * 0xffff).toString(16);
    const rede = `2001:db8:${grupo()}:${grupo()}`;
    const produto = await naAurora({ precoCentavos: 1000, estoqueInicial: 100 });
    const variacaoId = produto.variacoes[0]!.id;
    let ultimo = 200;
    for (let i = 0; i < 25 && ultimo === 200; i++) {
      const ip = `${rede}:${grupo()}:${grupo()}:${grupo()}:${i + 1}`;
      ultimo = (await adicionar(variacaoId, 1, { token: novoToken(), ip })).statusCode;
    }
    expect(ultimo).toBe(429);
  });
});

describe('vitrine: isolamento do carrinho entre lojas', () => {
  it('o mesmo token no Host da Brisa vê outro carrinho (vazio)', async () => {
    const token = novoToken();
    const produto = await naAurora();
    corpoCarrinho(await adicionar(produto.variacoes[0]!.id, 1, { token }));
    expect(corpoCarrinho(await ler({ token, host: BRISA })).itens).toEqual([]);
    expect(corpoCarrinho(await ler({ token })).itens).toHaveLength(1);
  });

  it('variação da Brisa no Host da Aurora: 404, e nada é gravado', async () => {
    const token = novoToken();
    const daBrisa = await naBrisa();
    const resposta = await adicionar(daBrisa.variacoes[0]!.id, 1, { token });
    expect(resposta.statusCode).toBe(404);
    const resumo = createHash('sha256').update(token).digest('hex');
    expect(await redis.exists(`tenant:${aurora.id}:carrinho:${resumo}`)).toBe(0);
    expect(await redis.exists(`tenant:${brisa.id}:carrinho:${resumo}`)).toBe(0);
  });

  it('linha com variação de outra loja posta direto no Redis nunca aparece', async () => {
    const token = novoToken();
    const daBrisa = await naBrisa();
    const resumo = createHash('sha256').update(token).digest('hex');
    const chave = `tenant:${aurora.id}:carrinho:${resumo}`;
    await redis.hset(chave, daBrisa.variacoes[0]!.id, '1|3990|1');
    // Campo que nem é UUID também não quebra a leitura.
    await redis.hset(chave, 'nao-e-uuid', '1|3990|2');
    await redis.pexpire(chave, 60_000);
    expect(corpoCarrinho(await ler({ token })).itens).toEqual([]);
  });
});
