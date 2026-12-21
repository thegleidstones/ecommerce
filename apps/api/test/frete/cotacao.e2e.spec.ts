import { randomBytes, randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  autorizacaoFreteRespostaSchema,
  checkoutConflitoSchema,
  cotacaoFreteRespostaSchema,
  pedidoRespostaSchema,
} from '@ecommerce/contratos';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { carregarConfiguracao, CONFIGURACAO } from '../../src/config/configuracao.js';
import { comoLojista, criarApp } from '../apoio/app.js';
import { naLoja } from '../apoio/banco.js';
import {
  APLICATIVO_FALSO,
  MelhorEnvioFalso,
  SERVICOS_FALSOS,
} from '../apoio/melhor-envio-falso.js';
import { comoVitrine, hostDaLoja, ipAleatorio } from '../apoio/vitrine.js';

// Cotação real e escolha do frete no checkout (etapa 5, fatia 8c; decisão 0009), contra o servidor
// falso do Melhor Envio. Cada teste usa lojas novas: cache e disjuntor são por loja.
const ME = '/painel/integracoes/frete/melhor_envio';
const PRECO = 5000;
const CEP_DESTINO = '20040002';
const CONTINGENCIA = { valorCentavos: 2500, prazoDias: 10 };
const POSTAGEM = 2;

const remetente = {
  nome: 'Loja Remetente',
  documento: '11222333000181',
  telefone: '11987654321',
  email: 'envio@teste.local',
  endereco: {
    cep: '01310100',
    logradouro: 'Av. Paulista',
    numero: '1000',
    bairro: 'Bela Vista',
    cidade: 'São Paulo',
    uf: 'SP',
  },
};

interface Loja {
  id: string;
  subdominio: string;
  dono: string;
}

let provedor: MelhorEnvioFalso;
let app: NestFastifyApplication;
let poolApp: pg.Pool;
let poolPlataforma: pg.Pool;

const consultar = <T extends pg.QueryResultRow>(
  loja: string,
  sql: string,
  valores: unknown[] = [],
) => naLoja(poolApp, loja, async (c) => (await c.query<T>(sql, valores)).rows);

function painel(metodo: 'GET' | 'PUT' | 'POST', url: string, loja: Loja, payload?: unknown) {
  return app.inject({
    method: metodo,
    url,
    headers: comoLojista(loja.dono, loja.id),
    ...(payload !== undefined && { payload: payload as Record<string, unknown> }),
  });
}

let momento = Date.now();

function vitrine(loja: Loja, caminho: string, corpo: unknown, token: string, chave?: string) {
  const texto = JSON.stringify(corpo);
  momento = Math.max(Date.now(), momento + 1);
  return app.inject({
    method: 'POST',
    url: caminho,
    headers: {
      ...comoVitrine(hostDaLoja(loja.subdominio), 'POST', caminho, {
        corpo: texto,
        carrinho: token,
        ip: ipAleatorio(),
        momento,
        idempotencia: chave,
      }),
      'content-type': 'application/json',
    },
    payload: texto,
  });
}

/** Loja com pagamento falso ativo, Melhor Envio conectado e ativo, e os dados de envio. */
async function novaLoja(
  envio: { contingencia?: typeof CONTINGENCIA | null; postagemDias?: number } = {},
): Promise<Loja> {
  const subdominio = `cotacao-${randomUUID().slice(0, 8)}`;
  const { rows } = await poolPlataforma.query<{ id: string }>(
    `insert into tenants (nome, subdominio, documento, status)
     values ('Loja Cotação', $1, '11222333000181', 'ativa') returning id`,
    [subdominio],
  );
  const id = rows[0]!.id;
  const dono = randomUUID();
  await poolPlataforma.query('insert into usuarios_lojista (id, nome, email) values ($1, $2, $3)', [
    dono,
    'dono',
    `${dono}@teste.local`,
  ]);
  await naLoja(poolPlataforma, id, (c) =>
    c.query("insert into membros_loja (tenant_id, usuario_id, papel) values ($1, $2, 'dono')", [
      id,
      dono,
    ]),
  );
  const loja = { id, subdominio, dono };
  await consultar(
    id,
    `insert into integracoes_loja
       (tenant_id, categoria, provedor, ambiente, ativa, status_conexao, testada_em)
     values ($1, 'pagamento', 'falso', 'sandbox', true, 'ok', now())`,
    [id],
  );
  const dados = await painel('PUT', '/painel/frete', loja, {
    remetente,
    contingencia: envio.contingencia === undefined ? CONTINGENCIA : envio.contingencia,
    postagemDias: envio.postagemDias ?? POSTAGEM,
  });
  expect(dados.statusCode, dados.body).toBe(200);

  // Autoriza pelo OAuth do falso e marca o teste como feito (o teste em si é da fatia 8a).
  const autorizar = await painel('POST', `${ME}/autorizar`, loja, { ambiente: 'sandbox' });
  const state = new URL(
    autorizacaoFreteRespostaSchema.parse(autorizar.json()).url,
  ).searchParams.get('state')!;
  const concluir = await painel('POST', `${ME}/concluir`, loja, {
    code: provedor.autorizar(),
    state,
  });
  expect(concluir.statusCode, concluir.body).toBe(200);
  await consultar(
    id,
    "update integracoes_loja set status_conexao = 'ok', testada_em = now() where provedor = 'melhor_envio'",
  );
  const ativar = await painel('POST', `${ME}/ativar`, loja);
  expect(ativar.statusCode, ativar.body).toBe(200);
  return loja;
}

async function novaVariacao(loja: Loja): Promise<string> {
  const produto = await painel('POST', '/painel/produtos', loja, {
    nome: `Cotação ${randomUUID().slice(0, 8)}`,
    status: 'ativo',
    variacoes: [
      {
        pesoG: 450,
        alturaMm: 41,
        larguraMm: 280,
        comprimentoMm: 350,
        custoCentavos: 1000,
        precoCentavos: PRECO,
        estoqueInicial: 20,
      },
    ],
  });
  expect(produto.statusCode, produto.body).toBe(201);
  return produto.json<{ variacoes: { id: string }[] }>().variacoes[0]!.id;
}

async function carrinho(loja: Loja, variacaoId: string, quantidade = 1): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const item = await vitrine(loja, '/vitrine/carrinho/itens', { variacaoId, quantidade }, token);
  expect(item.statusCode, item.body).toBe(200);
  return token;
}

const cotar = (loja: Loja, token: string, cep = CEP_DESTINO) =>
  vitrine(loja, '/vitrine/frete/cotacao', { cep }, token);

async function opcoes(loja: Loja, token: string, cep = CEP_DESTINO) {
  const resposta = await cotar(loja, token, cep);
  expect(resposta.statusCode, resposta.body).toBe(200);
  return cotacaoFreteRespostaSchema.parse(resposta.json()).opcoes;
}

function corpoCheckout(total: number, opcaoFreteId?: string) {
  const d = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10));
  for (const n of [9, 10]) {
    const soma = d.reduce((s, x, i) => s + x * (n + 1 - i), 0);
    d.push(((soma * 10) % 11) % 10);
  }
  return {
    cliente: {
      email: 'ana@exemplo.com',
      nome: 'Ana Souza',
      cpf: d.join(''),
      telefone: '11987654321',
    },
    endereco: { ...remetente.endereco, cep: CEP_DESTINO, cidade: 'Rio de Janeiro', uf: 'RJ' },
    metodoPagamento: 'pix',
    totalEsperadoCentavos: total,
    ...(opcaoFreteId ? { opcaoFreteId } : {}),
  };
}

const finalizar = (loja: Loja, token: string, corpo: unknown) =>
  vitrine(loja, '/vitrine/checkout', corpo, token, randomUUID());

const motivoDe = (resposta: { statusCode: number; body: string; json: () => unknown }) => {
  expect(resposta.statusCode, resposta.body).toBe(409);
  return checkoutConflitoSchema.parse(resposta.json()).motivo;
};

beforeAll(async () => {
  provedor = await MelhorEnvioFalso.iniciar();
  const config = carregarConfiguracao({
    ...process.env,
    LOG_LEVEL: 'silent',
    PAINEL_URL: 'http://painel.teste',
    MELHOR_ENVIO_URL_SANDBOX: provedor.url,
    MELHOR_ENVIO_CLIENT_ID_SANDBOX: APLICATIVO_FALSO.clientId,
    MELHOR_ENVIO_CLIENT_SECRET_SANDBOX: APLICATIVO_FALSO.clientSecret,
    MELHOR_ENVIO_CONTATO: 'contato@plataforma.exemplo',
    MELHOR_ENVIO_TIMEOUT_MS: '500',
  });
  app = await criarApp({ ajustar: (c) => c.overrideProvider(CONFIGURACAO).useValue(config) });
  const banco = inject('bancoE2E');
  poolApp = new pg.Pool({ connectionString: banco.urlApp, max: 3 });
  poolPlataforma = new pg.Pool({ connectionString: banco.urlPlataforma, max: 2 });
});

afterEach(() => provedor.limpar());

afterAll(async () => {
  await app?.close();
  await poolApp?.end();
  await poolPlataforma?.end();
  await provedor?.fechar();
});

describe('cotação do Melhor Envio', () => {
  it('opções ordenadas por valor, com a postagem no prazo; o corpo leva origem, destino, cm, kg e seguro', async () => {
    const loja = await novaLoja();
    const variacaoId = await novaVariacao(loja);
    const token = await carrinho(loja, variacaoId, 2);

    expect(await opcoes(loja, token)).toEqual([
      { id: '3', nome: '.Package', transportadora: 'Jadlog', prazoDias: 7, valorCentavos: 1990 },
      { id: '1', nome: 'PAC', transportadora: 'Correios', prazoDias: 8, valorCentavos: 3779 },
      { id: '2', nome: 'SEDEX', transportadora: 'Correios', prazoDias: 4, valorCentavos: 5250 },
    ]);
    const [chamada] = provedor.chamadasDeCotacao();
    expect(chamada!.corpo).toEqual({
      from: { postal_code: '01310100' },
      to: { postal_code: CEP_DESTINO },
      products: [
        {
          id: variacaoId,
          width: 28,
          height: 5,
          length: 35,
          weight: 0.45,
          insurance_value: 50,
          quantity: 2,
        },
      ],
    });
  });

  it('CEP sem atendimento: lista vazia, sem contingência; no checkout, 409 sem_entrega', async () => {
    const loja = await novaLoja();
    const token = await carrinho(loja, await novaVariacao(loja));
    provedor.cotacao = { status: 200, corpo: SERVICOS_FALSOS.filter((s) => 'error' in s) };
    expect(await opcoes(loja, token)).toEqual([]);
    expect(motivoDe(await finalizar(loja, token, corpoCheckout(PRECO)))).toBe('sem_entrega');
  });

  it('recusa do pedido pelo provedor (4xx): lista vazia, sem contingência e sem cache', async () => {
    const loja = await novaLoja();
    const variacaoId = await novaVariacao(loja);
    provedor.cotacao = 'recusa_pedido';
    expect(await opcoes(loja, await carrinho(loja, variacaoId))).toEqual([]);
    // Não vai para o cache nem abre o disjuntor: a próxima chama de novo.
    provedor.cotacao = { status: 200, corpo: SERVICOS_FALSOS };
    expect(await opcoes(loja, await carrinho(loja, variacaoId))).toHaveLength(3);
    expect(provedor.chamadasDeCotacao()).toHaveLength(2);
  });

  it.each(['demora', 'fora_do_ar', 'limite', 'recusa_token'] as const)(
    'provedor falha (%s): com contingência, a opção da loja; sem ela, 503',
    async (modo) => {
      const [com, sem] = [await novaLoja(), await novaLoja({ contingencia: null })];
      provedor.cotacao = modo;
      expect(await opcoes(com, await carrinho(com, await novaVariacao(com)))).toEqual([
        {
          id: 'contingencia',
          nome: 'Entrega padrão',
          transportadora: null,
          prazoDias: CONTINGENCIA.prazoDias + POSTAGEM,
          valorCentavos: CONTINGENCIA.valorCentavos,
        },
      ]);
      const resposta = await cotar(sem, await carrinho(sem, await novaVariacao(sem)));
      expect(resposta.statusCode, resposta.body).toBe(503);
      expect(resposta.json()).toMatchObject({ motivo: 'frete_indisponivel' });
    },
  );

  it('disjuntor: depois da falha, a cotação seguinte em 30 s não chama o provedor; outra loja não é afetada', async () => {
    const [loja, outra] = [await novaLoja(), await novaLoja()];
    const variacaoId = await novaVariacao(loja);
    provedor.cotacao = 'fora_do_ar';
    await opcoes(loja, await carrinho(loja, variacaoId));
    expect(provedor.chamadasDeCotacao()).toHaveLength(1);
    provedor.cotacao = { status: 200, corpo: SERVICOS_FALSOS };
    const [opcao] = await opcoes(loja, await carrinho(loja, variacaoId, 3));
    expect(opcao!.id).toBe('contingencia');
    expect(provedor.chamadasDeCotacao()).toHaveLength(1);
    // O disjuntor é da loja: a outra cota normalmente.
    expect(await opcoes(outra, await carrinho(outra, await novaVariacao(outra)))).toHaveLength(3);
    expect(provedor.chamadasDeCotacao()).toHaveLength(2);
  });

  it('cache: cotação igual não chama; quantidade, CEP ou postagem diferentes chamam; lojas não compartilham', async () => {
    const [a, b] = [await novaLoja(), await novaLoja()];
    const variacaoA = await novaVariacao(a);
    const chamadas = () => provedor.chamadasDeCotacao().length;

    await opcoes(a, await carrinho(a, variacaoA));
    await opcoes(a, await carrinho(a, variacaoA));
    expect(chamadas()).toBe(1);
    await opcoes(a, await carrinho(a, variacaoA, 2));
    expect(chamadas()).toBe(2);
    await opcoes(a, await carrinho(a, variacaoA), '30130010');
    expect(chamadas()).toBe(3);
    const mudou = await painel('PUT', '/painel/frete', a, {
      remetente,
      contingencia: CONTINGENCIA,
      postagemDias: 5,
    });
    expect(mudou.statusCode).toBe(200);
    const [primeira] = await opcoes(a, await carrinho(a, variacaoA));
    expect(primeira!.prazoDias).toBe(5 + 5);
    expect(chamadas()).toBe(4);

    // Mesmo carrinho (mesmas medidas e preço) e CEP na outra loja: chama de novo.
    await opcoes(b, await carrinho(b, await novaVariacao(b)));
    expect(chamadas()).toBe(5);
  });
});

describe('escolha do frete no checkout', () => {
  it('sem escolha usa a mais barata; com uma válida grava valor e foto; id adulterado ou total errado: 409', async () => {
    const loja = await novaLoja();
    const variacaoId = await novaVariacao(loja);

    const barata = await finalizar(
      loja,
      await carrinho(loja, variacaoId),
      corpoCheckout(PRECO + 1990),
    );
    expect(barata.statusCode, barata.body).toBe(201);
    expect(pedidoRespostaSchema.parse(barata.json()).freteCentavos).toBe(1990);

    const token = await carrinho(loja, variacaoId);
    expect(motivoDe(await finalizar(loja, token, corpoCheckout(PRECO + 3779, 'nao-existe')))).toBe(
      'frete_alterado',
    );
    expect(motivoDe(await finalizar(loja, token, corpoCheckout(PRECO + 1990, '1')))).toBe(
      'total_alterado',
    );
    const pac = await finalizar(loja, token, corpoCheckout(PRECO + 3779, '1'));
    expect(pac.statusCode, pac.body).toBe(201);
    const pedido = pedidoRespostaSchema.parse(pac.json());
    expect(pedido.freteCentavos).toBe(3779);
    const [linha] = await consultar<{ frete: unknown }>(
      loja.id,
      'select frete from pedidos where id = $1',
      [pedido.id],
    );
    expect(linha!.frete).toEqual({
      provedor: 'melhor_envio',
      servicoId: '1',
      nome: 'PAC',
      transportadora: 'Correios',
      prazoDias: 6 + POSTAGEM,
      contingencia: false,
      volumes: [
        {
          alturaCm: 4,
          larguraCm: 28,
          comprimentoCm: 35,
          pesoKg: 0.45,
          valorDeclaradoCentavos: 5000,
          produtos: [{ id: variacaoId, quantidade: 1 }],
        },
      ],
    });
  });

  it('com o provedor fora, a contingência vira o frete do pedido, marcada na foto', async () => {
    const loja = await novaLoja();
    provedor.cotacao = 'fora_do_ar';
    const token = await carrinho(loja, await novaVariacao(loja));
    const resposta = await finalizar(
      loja,
      token,
      corpoCheckout(PRECO + CONTINGENCIA.valorCentavos, 'contingencia'),
    );
    expect(resposta.statusCode, resposta.body).toBe(201);
    const [linha] = await consultar<{ frete: { contingencia: boolean; prazoDias: number } }>(
      loja.id,
      'select frete from pedidos where id = $1',
      [pedidoRespostaSchema.parse(resposta.json()).id],
    );
    expect(linha!.frete).toMatchObject({
      contingencia: true,
      servicoId: 'contingencia',
      prazoDias: CONTINGENCIA.prazoDias + POSTAGEM,
      volumes: [],
    });
  });
});
