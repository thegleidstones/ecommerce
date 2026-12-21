import { randomBytes, randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  CABECALHO_IDEMPOTENCIA,
  carrinhoVitrineSchema,
  checkoutConflitoSchema,
  cotacaoFreteRespostaSchema,
  pagamentoVitrineRespostaSchema,
  pedidoRespostaSchema,
  produtoPainelRespostaSchema,
} from '@ecommerce/contratos';
import { Redis } from 'ioredis';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { SEMENTE } from '../../src/infra/banco/semente/dados.js';
import {
  VERIFICADOR_HUMANO,
  type VerificadorHumano,
} from '../../src/modules/verificacao-humana/verificador-humano.js';
import { CarrinhoService } from '../../src/modules/vitrine/carrinho.service.js';
import { VerificadorHumanoTurnstile } from '../../src/modules/verificacao-humana/verificador-humano-turnstile.js';
import { comoLojista, criarApp } from '../apoio/app.js';
import { naLoja } from '../apoio/banco.js';
import { SECRETA_FALSA, SITE_FALSA, TurnstileFalso } from '../apoio/turnstile-falso.js';
import { comoVitrine, hostDaLoja, ipAleatorio } from '../apoio/vitrine.js';

// Checkout rápido pela API (etapa 4b, fatia 3a; decisão 0006).
const { aurora, brisa } = SEMENTE.lojas;
const AURORA = hostDaLoja(aurora.subdominio);
const BRISA = hostDaLoja(brisa.subdominio);
const FRETE = 2000;
const PRECO = 5000;
const MEDIDAS = { pesoG: 450, alturaMm: 40, larguraMm: 280, comprimentoMm: 350 };

let app: NestFastifyApplication;
let redis: Redis;
let pool: pg.Pool;

const novoToken = () => randomBytes(32).toString('base64url');

/** CPF válido ao acaso: o teto por CPF fica no Redis, que sobrevive entre execuções. */
function novoCpf(): string {
  const d = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10));
  for (const n of [9, 10]) {
    const soma = d.reduce((s, x, i) => s + x * (n + 1 - i), 0);
    d.push(((soma * 10) % 11) % 10);
  }
  return d.join('');
}

function corpoCheckout(total: number, cpf = novoCpf()) {
  return {
    cliente: { email: 'ana@exemplo.com', nome: 'Ana Souza', cpf, telefone: '11987654321' },
    endereco: {
      cep: '01310100',
      logradouro: 'Av. Paulista',
      numero: '1000',
      bairro: 'Bela Vista',
      cidade: 'São Paulo',
      uf: 'SP',
    },
    metodoPagamento: 'pix',
    totalEsperadoCentavos: total,
  };
}

interface Chamada {
  host?: string;
  token?: string;
  ip?: string;
  chave?: string;
}

let momento = Date.now();

function chamar(
  metodo: 'GET' | 'POST',
  caminho: string,
  corpo: unknown,
  { host = AURORA, token, ip = ipAleatorio(), chave }: Chamada = {},
) {
  const texto = corpo === undefined ? undefined : JSON.stringify(corpo);
  // Momento sempre diferente: duas chamadas iguais no mesmo milissegundo teriam a mesma assinatura.
  momento = Math.max(Date.now(), momento + 1);
  return app.inject({
    method: metodo,
    url: caminho,
    headers: {
      ...comoVitrine(host, metodo, caminho, {
        corpo: texto,
        carrinho: token,
        ip,
        momento,
        idempotencia: chave,
      }),
      ...(texto ? { 'content-type': 'application/json' } : {}),
    },
    ...(texto ? { payload: texto } : {}),
  });
}

const finalizar = (corpo: unknown, chamada: Chamada) =>
  chamar('POST', '/vitrine/checkout', corpo, { chave: randomUUID(), ...chamada });
const verPedido = (id: string, chamada: Chamada) =>
  chamar('GET', `/vitrine/pedidos/${id}`, undefined, chamada);

async function criarProduto(estoqueInicial: number) {
  const resposta = await app.inject({
    method: 'POST',
    url: '/painel/produtos',
    headers: comoLojista(SEMENTE.lojistas.donoAurora.id, aurora.id),
    payload: {
      nome: `Checkout ${randomUUID().slice(0, 8)}`,
      status: 'ativo',
      variacoes: [{ custoCentavos: 1000, ...MEDIDAS, precoCentavos: PRECO, estoqueInicial }],
    },
  });
  expect(resposta.statusCode, resposta.body).toBe(201);
  return produtoPainelRespostaSchema.parse(resposta.json()).variacoes[0]!.id;
}

async function carrinhoCom(variacaoId: string, quantidade = 1, host = AURORA) {
  const token = novoToken();
  const resposta = await chamar(
    'POST',
    '/vitrine/carrinho/itens',
    { variacaoId, quantidade },
    { host, token },
  );
  expect(resposta.statusCode, resposta.body).toBe(200);
  return token;
}

const itensNoCarrinho = async (token: string) =>
  carrinhoVitrineSchema.parse(
    (await chamar('GET', '/vitrine/carrinho', undefined, { token })).json(),
  ).itens.length;

function pedidoDe(
  resposta: { statusCode: number; body: string; json: () => unknown },
  status = 201,
) {
  expect(resposta.statusCode, resposta.body).toBe(status);
  return pedidoRespostaSchema.parse(resposta.json());
}

function conflitoDe(resposta: { statusCode: number; body: string; json: () => unknown }) {
  expect(resposta.statusCode, resposta.body).toBe(409);
  return checkoutConflitoSchema.parse(resposta.json());
}

const consultar = <T extends pg.QueryResultRow>(sql: string, params: unknown[], loja = aurora.id) =>
  naLoja(pool, loja, async (c) => (await c.query<T>(sql, params)).rows);

const pedidosDaVariacao = (variacaoId: string) =>
  consultar<{ pedido_id: string }>('select pedido_id from pedido_itens where variacao_id = $1', [
    variacaoId,
  ]);

beforeAll(async () => {
  app = await criarApp();
  redis = new Redis(process.env.REDIS_URL!);
  pool = new pg.Pool({ connectionString: inject('bancoE2E').urlApp, max: 4 });
});

afterAll(async () => {
  await app?.close();
  redis?.disconnect();
  await pool?.end();
});

describe('vitrine: frete e checkout', () => {
  it('cota o frete fixo; carrinho vazio dá 409', async () => {
    const token = await carrinhoCom(await criarProduto(3));
    const cotacao = await chamar('POST', '/vitrine/frete/cotacao', { cep: '01310-100' }, { token });
    expect(cotacao.statusCode, cotacao.body).toBe(200);
    expect(cotacaoFreteRespostaSchema.parse(cotacao.json()).opcoes[0]!.valorCentavos).toBe(FRETE);
    const vazio = await chamar(
      'POST',
      '/vitrine/frete/cotacao',
      { cep: '01310100' },
      { token: novoToken() },
    );
    expect(conflitoDe(vazio)).toEqual({ motivo: 'carrinho_vazio' });
  });

  it('cria o pedido com reservas e evento, apaga o carrinho e não devolve dado pessoal', async () => {
    const variacaoId = await criarProduto(5);
    const token = await carrinhoCom(variacaoId, 2);
    const resposta = await finalizar(corpoCheckout(2 * PRECO + FRETE), { token });
    const pedido = pedidoDe(resposta);
    expect(pedido).toMatchObject({
      status: 'aguardando_pagamento',
      subtotalCentavos: 2 * PRECO,
      freteCentavos: FRETE,
      totalCentavos: 2 * PRECO + FRETE,
    });
    expect(resposta.body).not.toMatch(/ana@exemplo|Ana Souza|Paulista|11987654321/);
    expect(resposta.headers['cache-control']).toBe('no-store');

    const reservas = await consultar(
      "select 1 from reservas_estoque where pedido_id = $1 and status = 'ativa'",
      [pedido.id],
    );
    expect(reservas).toHaveLength(1);
    const eventos = await consultar<{ tipo: string }>(
      'select tipo from outbox_eventos where agregado_id = $1',
      [pedido.id],
    );
    expect(eventos.map((e) => e.tipo)).toEqual(['pedido.criado']);
    const [gravado] = await consultar<{ hash_corpo: string; carrinho_resumo: string }>(
      'select hash_corpo, carrinho_resumo from pedidos where id = $1',
      [pedido.id],
    );
    expect(gravado!.carrinho_resumo).not.toContain(token);
    expect(await itensNoCarrinho(token)).toBe(0);

    expect(pedidoDe(await verPedido(pedido.id, { token }), 200)).toEqual(pedido);
  });

  it('mesma chave 5 vezes em paralelo: um pedido e a mesma resposta', async () => {
    const variacaoId = await criarProduto(10);
    const token = await carrinhoCom(variacaoId);
    const corpo = corpoCheckout(PRECO + FRETE);
    const chave = randomUUID();
    const respostas = await Promise.all(
      Array.from({ length: 5 }, () => finalizar(corpo, { token, chave })),
    );
    expect(respostas.map((r) => r.statusCode).sort()).toEqual([200, 200, 200, 200, 201]);
    const ids = respostas.map((r) => pedidoRespostaSchema.parse(r.json()).id);
    expect(new Set(ids).size).toBe(1);
    expect(await pedidosDaVariacao(variacaoId)).toHaveLength(1);
  });

  it('mesma chave com outro corpo ou outro carrinho: 422', async () => {
    const variacaoId = await criarProduto(10);
    const token = await carrinhoCom(variacaoId);
    const corpo = corpoCheckout(PRECO + FRETE);
    const chave = randomUUID();
    pedidoDe(await finalizar(corpo, { token, chave }));
    const outroCorpo = { ...corpo, cliente: { ...corpo.cliente, nome: 'Ana Souza Lima' } };
    expect((await finalizar(outroCorpo, { token, chave })).statusCode).toBe(422);
    const outro = await carrinhoCom(variacaoId);
    expect((await finalizar(corpo, { token: outro, chave })).statusCode).toBe(422);
    expect(await pedidosDaVariacao(variacaoId)).toHaveLength(1);
  });

  it('chave de idempotência fora da assinatura ou trocada depois de assinar: 401', async () => {
    const variacaoId = await criarProduto(5);
    const token = await carrinhoCom(variacaoId);
    const texto = JSON.stringify(corpoCheckout(PRECO + FRETE));
    const caminho = '/vitrine/checkout';
    const enviar = (cabecalhos: Record<string, string>) =>
      app.inject({
        method: 'POST',
        url: caminho,
        headers: { ...cabecalhos, 'content-type': 'application/json' },
        payload: texto,
        remoteAddress: ipAleatorio(),
      });
    // Assinada sem a chave (como a v2) e enviada com ela.
    const semChave = comoVitrine(AURORA, 'POST', caminho, { corpo: texto, carrinho: token });
    expect((await enviar({ ...semChave, [CABECALHO_IDEMPOTENCIA]: randomUUID() })).statusCode).toBe(
      401,
    );
    // Assinada com uma chave e enviada com outra.
    const assinada = comoVitrine(AURORA, 'POST', caminho, {
      corpo: texto,
      carrinho: token,
      idempotencia: randomUUID(),
      momento: Date.now() + 1,
    });
    expect((await enviar({ ...assinada, [CABECALHO_IDEMPOTENCIA]: randomUUID() })).statusCode).toBe(
      401,
    );
    expect(await pedidosDaVariacao(variacaoId)).toEqual([]);
  });

  it('a repetição com outro token de verificação devolve o mesmo pedido (não 422)', async () => {
    const variacaoId = await criarProduto(5);
    const token = await carrinhoCom(variacaoId);
    const corpo = corpoCheckout(PRECO + FRETE);
    const chave = randomUUID();
    const primeiro = pedidoDe(
      await finalizar({ ...corpo, verificacaoHumana: 'token-1' }, { token, chave }),
    );
    // A repetição devolve o pedido sem pedir outro desafio (o token vale uma vez só).
    const verificador = app.get<VerificadorHumano>(VERIFICADOR_HUMANO);
    const espiao = vi.spyOn(verificador, 'verificar');
    try {
      const repetido = await finalizar(
        { ...corpo, verificacaoHumana: 'token-2' },
        { token, chave },
      );
      expect(pedidoDe(repetido, 200).id).toBe(primeiro.id);
      expect(espiao).not.toHaveBeenCalled();
    } finally {
      espiao.mockRestore();
    }
    expect(await pedidosDaVariacao(variacaoId)).toHaveLength(1);
  });

  it('verificação humana recusada: 400 e nada é criado', async () => {
    const variacaoId = await criarProduto(5);
    const token = await carrinhoCom(variacaoId);
    const verificador = app.get<VerificadorHumano>(VERIFICADOR_HUMANO);
    const espiao = vi.spyOn(verificador, 'verificar').mockResolvedValueOnce(false);
    try {
      const resposta = await finalizar(
        { ...corpoCheckout(PRECO + FRETE), verificacaoHumana: 'token-recusado' },
        { token },
      );
      expect(resposta.statusCode).toBe(400);
      expect(resposta.json()).toMatchObject({ motivo: 'verificacao_humana' });
      expect(espiao).toHaveBeenCalledWith('token-recusado');
    } finally {
      espiao.mockRestore();
    }
    expect(await pedidosDaVariacao(variacaoId)).toEqual([]);
    expect(await itensNoCarrinho(token)).toBe(1);
  });

  it('saldo 1 e 10 compras simultâneas: exatamente 1 pedido, as outras sem saldo', async () => {
    const variacaoId = await criarProduto(1);
    const tokens: string[] = [];
    for (let i = 0; i < 10; i++) tokens.push(await carrinhoCom(variacaoId));
    const respostas = await Promise.all(
      tokens.map((token) => finalizar(corpoCheckout(PRECO + FRETE), { token })),
    );
    const criados = respostas.filter((r) => r.statusCode === 201);
    expect(criados).toHaveLength(1);
    for (const r of respostas.filter((x) => x.statusCode !== 201)) {
      expect(conflitoDe(r)).toEqual({ motivo: 'sem_saldo', variacaoIds: [variacaoId] });
    }
    expect(await pedidosDaVariacao(variacaoId)).toHaveLength(1);
  });

  it('preço mudado depois de a página mostrar o total: 409 e nada é criado', async () => {
    const variacaoId = await criarProduto(5);
    const token = await carrinhoCom(variacaoId);
    const mudanca = await app.inject({
      method: 'PATCH',
      url: `/painel/variacoes/${variacaoId}`,
      headers: comoLojista(SEMENTE.lojistas.donoAurora.id, aurora.id),
      payload: { precoCentavos: 7000 },
    });
    expect(mudanca.statusCode, mudanca.body).toBe(200);
    expect(conflitoDe(await finalizar(corpoCheckout(PRECO + FRETE), { token }))).toEqual({
      motivo: 'total_alterado',
      totalCentavos: 7000 + FRETE,
    });
    expect(await pedidosDaVariacao(variacaoId)).toEqual([]);
    expect(await itensNoCarrinho(token)).toBe(1);
  });

  it('um item fora de estoque recusa o pedido inteiro', async () => {
    const comSaldo = await criarProduto(5);
    const semSaldo = await criarProduto(1);
    const token = await carrinhoCom(comSaldo);
    await chamar(
      'POST',
      '/vitrine/carrinho/itens',
      { variacaoId: semSaldo, quantidade: 2 },
      { token },
    );
    expect(conflitoDe(await finalizar(corpoCheckout(3 * PRECO + FRETE), { token }))).toEqual({
      motivo: 'sem_saldo',
      variacaoIds: [semSaldo],
    });
    expect(await pedidosDaVariacao(comSaldo)).toEqual([]);
  });

  it('carrinho vazio 409; sem carrinho, sem chave ou corpo inválido 400', async () => {
    const corpo = corpoCheckout(PRECO);
    expect(conflitoDe(await finalizar(corpo, { token: novoToken() }))).toEqual({
      motivo: 'carrinho_vazio',
    });
    expect((await finalizar(corpo, {})).statusCode).toBe(400);
    expect(
      (await chamar('POST', '/vitrine/checkout', corpo, { token: novoToken() })).statusCode,
    ).toBe(400);
    const invalido = await finalizar({ ...corpo, itens: [] }, { token: novoToken() });
    expect(invalido.statusCode).toBe(400);
    expect(invalido.body).not.toContain(corpo.cliente.cpf);
  });

  it('duas chaves em paralelo no mesmo carrinho: um pedido só', async () => {
    const variacaoId = await criarProduto(10);
    const token = await carrinhoCom(variacaoId);
    const corpo = corpoCheckout(PRECO + FRETE);
    const respostas = await Promise.all([finalizar(corpo, { token }), finalizar(corpo, { token })]);
    expect(respostas.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(conflitoDe(respostas.find((r) => r.statusCode === 409)!)).toEqual({
      motivo: 'carrinho_vazio',
    });
    expect(await pedidosDaVariacao(variacaoId)).toHaveLength(1);
  });

  it('limite por CPF conta pedidos criados: tentativas falhas e repetições não bloqueiam', async () => {
    const cpf = novoCpf();
    const variacaoId = await criarProduto(20);
    const corpo = corpoCheckout(PRECO + FRETE, cpf);
    for (let i = 0; i < 7; i++) {
      conflitoDe(await finalizar(corpoCheckout(1, cpf), { token: novoToken() }));
    }
    const token = await carrinhoCom(variacaoId);
    const chave = randomUUID();
    pedidoDe(await finalizar(corpo, { token, chave }));
    for (let i = 0; i < 6; i++) pedidoDe(await finalizar(corpo, { token, chave }), 200);
    for (let i = 0; i < 4; i++) {
      pedidoDe(await finalizar(corpo, { token: await carrinhoCom(variacaoId) }));
    }
    const sexto = await finalizar(corpo, { token: await carrinhoCom(variacaoId) });
    expect(sexto.statusCode).toBe(429);
  });

  it('reenviar a mesma chave muitas vezes devolve o pedido, nunca 429', async () => {
    const token = await carrinhoCom(await criarProduto(5));
    const corpo = corpoCheckout(PRECO + FRETE);
    const chave = randomUUID();
    const pedido = pedidoDe(await finalizar(corpo, { token, chave }));
    for (let i = 0; i < 12; i++) {
      expect(pedidoDe(await finalizar(corpo, { token, chave }), 200).id).toBe(pedido.id);
    }
  });

  it('limpeza do carrinho falhou: outra chave leva ao pedido, sem criar outro', async () => {
    const variacaoId = await criarProduto(10);
    const token = await carrinhoCom(variacaoId);
    const carrinho = app.get(CarrinhoService);
    const espiao = vi
      .spyOn(carrinho, 'removerCompradas')
      .mockRejectedValueOnce(new Error('redis fora'))
      .mockRejectedValueOnce(new Error('redis fora'));
    try {
      const pedido = pedidoDe(await finalizar(corpoCheckout(PRECO + FRETE), { token }));
      expect(await itensNoCarrinho(token)).toBe(1);
      expect(conflitoDe(await finalizar(corpoCheckout(PRECO + FRETE), { token }))).toEqual({
        motivo: 'ja_finalizado',
        pedidoId: pedido.id,
      });
      expect(await pedidosDaVariacao(variacaoId)).toHaveLength(1);
      expect(await itensNoCarrinho(token)).toBe(0);
    } finally {
      espiao.mockRestore();
    }
  });

  it('o mesmo carrinho com outros itens depois da compra cria outro pedido', async () => {
    const variacaoId = await criarProduto(10);
    const token = await carrinhoCom(variacaoId);
    pedidoDe(await finalizar(corpoCheckout(PRECO + FRETE), { token }));
    const adicionado = await chamar(
      'POST',
      '/vitrine/carrinho/itens',
      { variacaoId, quantidade: 2 },
      { token },
    );
    expect(adicionado.statusCode, adicionado.body).toBe(200);
    pedidoDe(await finalizar(corpoCheckout(2 * PRECO + FRETE), { token }));
    expect(await pedidosDaVariacao(variacaoId)).toHaveLength(2);
  });

  it('comprar de novo exatamente o mesmo item depois da compra cria outro pedido', async () => {
    const variacaoId = await criarProduto(10);
    const token = await carrinhoCom(variacaoId);
    pedidoDe(await finalizar(corpoCheckout(PRECO + FRETE), { token }));
    expect(await itensNoCarrinho(token)).toBe(0);
    const adicionado = await chamar(
      'POST',
      '/vitrine/carrinho/itens',
      { variacaoId, quantidade: 1 },
      { token },
    );
    expect(adicionado.statusCode, adicionado.body).toBe(200);
    pedidoDe(await finalizar(corpoCheckout(PRECO + FRETE), { token }));
    expect(await pedidosDaVariacao(variacaoId)).toHaveLength(2);
  });

  it('as chaves de limite da vitrine ficam no espaço da loja', async () => {
    const globais = await redis.keys('limite:vitrine-*');
    if (globais.length > 0) await redis.del(...globais);
    const token = await carrinhoCom(await criarProduto(3));
    await chamar('POST', '/vitrine/frete/cotacao', { cep: '01310100' }, { token });
    pedidoDe(await finalizar(corpoCheckout(PRECO + FRETE), { token }));
    expect(await redis.keys('limite:vitrine-*')).toEqual([]);
    expect((await redis.keys(`tenant:${aurora.id}:limite:*`)).length).toBeGreaterThan(0);
  });

  it('limite por IP na loja: 429', async () => {
    const ip = ipAleatorio();
    let ultimo = 0;
    for (let i = 0; i < 12 && ultimo !== 429; i++) {
      ultimo = (await finalizar(corpoCheckout(1), { token: novoToken(), ip })).statusCode;
    }
    expect(ultimo).toBe(429);
  });
});

describe('vitrine: pedido do comprador e isolamento entre lojas', () => {
  it('só o carrinho que criou lê o pedido; outro, outra loja ou sem carrinho: 404', async () => {
    const token = await carrinhoCom(await criarProduto(3));
    const pedido = pedidoDe(await finalizar(corpoCheckout(PRECO + FRETE), { token }));
    expect((await verPedido(pedido.id, { token: novoToken() })).statusCode).toBe(404);
    expect((await verPedido(pedido.id, { token, host: BRISA })).statusCode).toBe(404);
    expect((await verPedido(pedido.id, {})).statusCode).toBe(404);
    expect((await verPedido(randomUUID(), { token })).statusCode).toBe(404);
  });

  it('a mesma chave em outra loja não devolve o pedido da primeira', async () => {
    const token = await carrinhoCom(await criarProduto(3));
    const corpo = corpoCheckout(PRECO + FRETE);
    const chave = randomUUID();
    pedidoDe(await finalizar(corpo, { token, chave }));
    const naBrisa = await finalizar(corpo, { token, chave, host: BRISA });
    expect(conflitoDe(naBrisa)).toEqual({ motivo: 'carrinho_vazio' });
  });

  it('formas de pagamento: cada loja vê só as da própria integração, sem cache', async () => {
    const naAurora = await chamar('GET', '/vitrine/pagamento', undefined);
    expect(naAurora.statusCode, naAurora.body).toBe(200);
    expect(naAurora.headers['cache-control']).toBe('no-store');
    expect(pagamentoVitrineRespostaSchema.parse(naAurora.json())).toEqual({
      metodos: ['pix', 'cartao'],
      verificacao: null,
    });
    const naBrisa = await chamar('GET', '/vitrine/pagamento', undefined, { host: BRISA });
    expect(pagamentoVitrineRespostaSchema.parse(naBrisa.json())).toMatchObject({
      metodos: ['pix'],
    });
    // Sem a assinatura da loja, nada.
    expect((await app.inject({ method: 'GET', url: '/vitrine/pagamento' })).statusCode).toBe(401);
  });
});

describe('checkout com o Turnstile (etapa 5, fatia 7)', () => {
  let turnstile: TurnstileFalso;

  beforeAll(async () => {
    turnstile = await TurnstileFalso.iniciar();
    // Último bloco do arquivo: troca a `app` das funções de apoio pela API com o verificador real,
    // sem manter as duas abertas (conexões do Postgres).
    await app.close();
    app = await criarApp({
      ajustar: (construtor) =>
        construtor.overrideProvider(VERIFICADOR_HUMANO).useValue(
          new VerificadorHumanoTurnstile({
            url: turnstile.url,
            chaveSite: SITE_FALSA,
            chaveSecreta: SECRETA_FALSA,
            dominioLojas: 'lojas.teste',
            timeoutMs: 1_000,
            log: { warn: () => undefined },
          }),
        ),
    });
  });
  afterEach(() => turnstile.limpar());
  afterAll(() => turnstile?.fechar());

  const reservasDe = (variacaoId: string) =>
    consultar('select 1 from reservas_estoque where variacao_id = $1', [variacaoId]);
  const nadaCriado = async (variacaoId: string, token: string) => {
    expect(await pedidosDaVariacao(variacaoId)).toEqual([]);
    expect(await reservasDe(variacaoId)).toEqual([]);
    expect(await itensNoCarrinho(token)).toBe(1);
  };

  it('desafio válido cria o pedido; repetir a mesma chave não chama a Cloudflare', async () => {
    const variacaoId = await criarProduto(5);
    const token = await carrinhoCom(variacaoId);
    const chave = randomUUID();
    const verificacaoHumana = turnstile.emitir(randomUUID());
    const corpo = { ...corpoCheckout(PRECO + FRETE), verificacaoHumana };
    const pedido = pedidoDe(await finalizar(corpo, { token, chave }));
    expect(turnstile.chamadas).toEqual([{ secret: SECRETA_FALSA, response: verificacaoHumana }]);
    expect(pedidoDe(await finalizar(corpo, { token, chave }), 200).id).toBe(pedido.id);
    expect(turnstile.chamadas).toHaveLength(1);
  });

  it('desafio ausente, inventado, repetido ou de outra página: 400 e nada é criado', async () => {
    const variacaoId = await criarProduto(5);
    const token = await carrinhoCom(variacaoId);
    const gasto = turnstile.emitir(randomUUID());
    const outro = await carrinhoCom(await criarProduto(1));
    pedidoDe(
      await finalizar(
        { ...corpoCheckout(PRECO + FRETE), verificacaoHumana: gasto },
        { token: outro },
      ),
    );
    const deFora = turnstile.emitir(randomUUID(), { hostname: 'exemplo.com' });
    for (const verificacaoHumana of [undefined, 'inventado', gasto, deFora]) {
      const resposta = await finalizar(
        { ...corpoCheckout(PRECO + FRETE), verificacaoHumana },
        { token },
      );
      expect(resposta.statusCode, resposta.body).toBe(400);
      expect(resposta.json()).toMatchObject({ motivo: 'verificacao_humana' });
    }
    await nadaCriado(variacaoId, token);
  });

  it('Cloudflare fora do ar: 503 sem pedido nem reserva; depois, a mesma chave compra', async () => {
    const variacaoId = await criarProduto(5);
    const token = await carrinhoCom(variacaoId);
    const chave = randomUUID();
    const corpo = corpoCheckout(PRECO + FRETE);
    turnstile.falharCom(503);
    const resposta = await finalizar(
      { ...corpo, verificacaoHumana: turnstile.emitir(randomUUID()) },
      { token, chave },
    );
    expect(resposta.statusCode, resposta.body).toBe(503);
    expect(resposta.json()).toMatchObject({ motivo: 'verificacao_indisponivel' });
    await nadaCriado(variacaoId, token);

    turnstile.limpar();
    const verificacaoHumana = turnstile.emitir(randomUUID());
    pedidoDe(await finalizar({ ...corpo, verificacaoHumana }, { token, chave }));
  });

  it('a loja recebe a chave do site, nunca a secreta', async () => {
    const resposta = await chamar('GET', '/vitrine/pagamento', undefined);
    expect(pagamentoVitrineRespostaSchema.parse(resposta.json()).verificacao).toEqual({
      provedor: 'turnstile',
      chaveSite: SITE_FALSA,
    });
    expect(resposta.body).not.toContain(SECRETA_FALSA);
  });
});
