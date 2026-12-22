import { randomBytes, randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  autorizacaoFreteRespostaSchema,
  cancelamentoConflitoSchema,
  envioConflitoSchema,
  envioPainelSchema,
  impressaoEnvioRespostaSchema,
  opcoesEnvioRespostaSchema,
  pedidoDetalhePainelSchema,
  pedidoRespostaSchema,
} from '@ecommerce/contratos';
import type { Redis } from 'ioredis';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { carregarConfiguracao, CONFIGURACAO } from '../../src/config/configuracao.js';
import { executarTransacao } from '../../src/infra/banco/transacao.js';
import { VarredorPedidos } from '../../src/infra/banco/varredor-pedidos.service.js';
import { chaveRedisDaLoja } from '../../src/infra/redis/chaves.js';
import { REDIS } from '../../src/infra/redis/redis.module.js';
import { ContextoRequisicao } from '../../src/infra/contexto/contexto.js';
import type { DadosJobEvento } from '../../src/infra/filas/filas.js';
import { executarJobDaLoja } from '../../src/infra/filas/job-da-loja.js';
import { EnvioCancelamentoConsumidor } from '../../src/modules/frete/envio-cancelamento.consumidor.js';
import { EnvioSolicitadoConsumidor } from '../../src/modules/frete/envio-solicitado.consumidor.js';
import {
  EVENTO_ENVIO_CANCELAMENTO,
  EVENTO_ENVIO_FALHOU,
  EVENTO_ENVIO_POSTADO,
  EVENTO_ENVIO_SOLICITADO,
} from '../../src/modules/frete/envios.js';
import { type DesfechoEnvio, EnviosService } from '../../src/modules/frete/envios.service.js';
import { RastreioEnviosService } from '../../src/modules/frete/rastreio-envios.service.js';
import { PedidosService } from '../../src/modules/pedidos/pedidos.service.js';
import { comoLojista, criarApp } from '../apoio/app.js';
import { naLoja } from '../apoio/banco.js';
import {
  APLICATIVO_FALSO,
  MelhorEnvioFalso,
  SERVICOS_FALSOS,
} from '../apoio/melhor-envio-falso.js';
import { comoVitrine, hostDaLoja, ipAleatorio } from '../apoio/vitrine.js';

// Etiqueta do Melhor Envio (etapa 5, fatia 8d-a; decisão 0009), contra o servidor falso. Cada teste
// usa lojas novas: cache da cotação, tetos e travas são por loja.
const ME = '/painel/integracoes/frete/melhor_envio';
const PRECO = 5000;
const CEP_DESTINO = '20040002';
const CHAVE = '35261200000000000000005500100000000110000006';
const DECLARACAO = { documento: { tipo: 'declaracao' } };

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
  inscricaoEstadual: '123456789',
};

interface Loja {
  id: string;
  subdominio: string;
  dono: string;
  gerente: string;
  operador: string;
}

let provedor: MelhorEnvioFalso;
let app: NestFastifyApplication;
let poolApp: pg.Pool;
let poolPlataforma: pg.Pool;
let contexto: ContextoRequisicao;
let envios: EnviosService;

const consultar = <T extends pg.QueryResultRow>(
  loja: string,
  sql: string,
  valores: unknown[] = [],
) => naLoja(poolApp, loja, async (c) => (await c.query<T>(sql, valores)).rows);

function painel(
  metodo: 'GET' | 'PUT' | 'POST',
  url: string,
  loja: Loja,
  payload?: unknown,
  usuario = loja.dono,
  lojaCabecalho = loja.id,
) {
  return app.inject({
    method: metodo,
    url,
    headers: comoLojista(usuario, lojaCabecalho),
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

async function novoUsuario(loja: string, papel: string): Promise<string> {
  const id = randomUUID();
  await poolPlataforma.query('insert into usuarios_lojista (id, nome, email) values ($1, $2, $3)', [
    id,
    papel,
    `${id}@teste.local`,
  ]);
  await naLoja(poolPlataforma, loja, (c) =>
    c.query('insert into membros_loja (tenant_id, usuario_id, papel) values ($1, $2, $3)', [
      loja,
      id,
      papel,
    ]),
  );
  return id;
}

/** Loja com pagamento falso, Melhor Envio conectado e ativo e os dados de envio; três papéis. */
async function novaLoja(): Promise<Loja> {
  const subdominio = `envio-${randomUUID().slice(0, 8)}`;
  const { rows } = await poolPlataforma.query<{ id: string }>(
    `insert into tenants (nome, subdominio, documento, status)
     values ('Loja Envio', $1, '11222333000181', 'ativa') returning id`,
    [subdominio],
  );
  const id = rows[0]!.id;
  const loja: Loja = {
    id,
    subdominio,
    dono: await novoUsuario(id, 'dono'),
    gerente: await novoUsuario(id, 'gerente'),
    operador: await novoUsuario(id, 'operador'),
  };
  await consultar(
    id,
    `insert into integracoes_loja
       (tenant_id, categoria, provedor, ambiente, ativa, status_conexao, testada_em)
     values ($1, 'pagamento', 'falso', 'sandbox', true, 'ok', now())`,
    [id],
  );
  const dados = await painel('PUT', '/painel/frete', loja, {
    remetente,
    contingencia: { valorCentavos: 2500, prazoDias: 10 },
    postagemDias: 1,
  });
  expect(dados.statusCode, dados.body).toBe(200);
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
    nome: `Envio ${randomUUID().slice(0, 8)}`,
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

function novoCpf(): string {
  const d = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10));
  for (const n of [9, 10]) {
    const soma = d.reduce((s, x, i) => s + x * (n + 1 - i), 0);
    d.push(((soma * 10) % 11) % 10);
  }
  return d.join('');
}

/**
 * Pedido criado pelo checkout com o frete `servicoId` (ou a contingência, com o provedor fora do
 * ar) e marcado como pago. `pago: false` deixa aguardando pagamento.
 */
async function novoPedido(
  loja: Loja,
  opcoes: { servicoId?: string; contingencia?: boolean; pago?: boolean } = {},
): Promise<string> {
  const variacaoId = await novaVariacao(loja);
  const token = randomBytes(32).toString('base64url');
  const item = await vitrine(loja, '/vitrine/carrinho/itens', { variacaoId, quantidade: 2 }, token);
  expect(item.statusCode, item.body).toBe(200);
  if (opcoes.contingencia) provedor.cotacao = 'fora_do_ar';
  const cotacao = await vitrine(loja, '/vitrine/frete/cotacao', { cep: CEP_DESTINO }, token);
  expect(cotacao.statusCode, cotacao.body).toBe(200);
  const opcao = cotacao
    .json<{ opcoes: { id: string; valorCentavos: number }[] }>()
    .opcoes.find(
      (o) => o.id === (opcoes.contingencia ? 'contingencia' : (opcoes.servicoId ?? '1')),
    )!;
  provedor.cotacao = { status: 200, corpo: SERVICOS_FALSOS };
  const pedido = await vitrine(
    loja,
    '/vitrine/checkout',
    {
      cliente: {
        email: 'ana@exemplo.com',
        nome: 'Ana Souza',
        cpf: novoCpf(),
        telefone: '21987654321',
      },
      endereco: {
        ...remetente.endereco,
        cep: CEP_DESTINO,
        cidade: 'Rio de Janeiro',
        uf: 'RJ',
        complemento: 'Ap 2',
      },
      metodoPagamento: 'pix',
      totalEsperadoCentavos: 2 * PRECO + opcao.valorCentavos,
      opcaoFreteId: opcao.id,
    },
    token,
    randomUUID(),
  );
  expect(pedido.statusCode, pedido.body).toBe(201);
  const { id } = pedidoRespostaSchema.parse(pedido.json());
  // A cotação com o provedor fora abriu o disjuntor da loja (30 s): os testes seguem sem esperar.
  if (opcoes.contingencia) {
    await app.get<Redis>(REDIS).del(chaveRedisDaLoja(loja.id, 'frete-disjuntor'));
  }
  if (opcoes.pago !== false) {
    await consultar(loja.id, "update pedidos set status = 'pago', pago_em = now() where id = $1", [
      id,
    ]);
  }
  return id;
}

const comprar = (loja: Loja, pedidoId: string, corpo: unknown = DECLARACAO, usuario?: string) =>
  painel('POST', `/painel/pedidos/${pedidoId}/envio`, loja, corpo, usuario);

const motivoDe = (resposta: { statusCode: number; body: string; json: () => unknown }) => {
  expect(resposta.statusCode, resposta.body).toBe(409);
  return envioConflitoSchema.parse(resposta.json()).motivo;
};

async function detalhe(loja: Loja, pedidoId: string, usuario = loja.dono) {
  const resposta = await painel('GET', `/painel/pedidos/${pedidoId}`, loja, undefined, usuario);
  expect(resposta.statusCode, resposta.body).toBe(200);
  return pedidoDetalhePainelSchema.parse(resposta.json());
}

/** Último evento do tipo no outbox da loja, como o worker o recebe. */
async function evento(loja: Loja, tipo: string): Promise<DadosJobEvento> {
  const [linha] = await consultar<{
    id: string;
    agregado_id: string;
    dados: Record<string, unknown>;
  }>(
    loja.id,
    `select id, agregado_id, dados from outbox_eventos where tipo = $1
     order by criado_em desc limit 1`,
    [tipo],
  );
  return {
    tenantId: loja.id,
    eventoId: linha!.id,
    tipo,
    agregadoId: linha!.agregado_id,
    dados: linha!.dados,
  };
}

const naLojaDoJob = <T>(loja: Loja, fn: () => Promise<T>) =>
  executarJobDaLoja(contexto, { tenantId: loja.id }, null, fn);

const processar = (loja: Loja, job: DadosJobEvento): Promise<DesfechoEnvio> =>
  naLojaDoJob(loja, () => new EnvioSolicitadoConsumidor(envios).comprar(job));

const processarCancelamento = async (loja: Loja): Promise<DesfechoEnvio> => {
  const job = await evento(loja, EVENTO_ENVIO_CANCELAMENTO);
  return naLojaDoJob(loja, () => new EnvioCancelamentoConsumidor(envios).cancelar(job));
};

/** Pede e processa a compra até o fim. */
async function comprarEProcessar(loja: Loja, pedidoId: string) {
  const resposta = await comprar(loja, pedidoId);
  expect(resposta.statusCode, resposta.body).toBe(202);
  expect(await processar(loja, await evento(loja, EVENTO_ENVIO_SOLICITADO))).toBe('gerado');
}

const totalEnvios = async (loja: Loja, pedidoId: string) =>
  (
    await consultar<{ total: number }>(
      loja.id,
      'select count(*)::int as total from envios where pedido_id = $1',
      [pedidoId],
    )
  )[0]!.total;

const etiquetasDe = (loja: Loja, pedidoId: string) =>
  consultar<{ volume: number; estado: string; id_externo: string | null }>(
    loja.id,
    `select e.volume, e.estado, e.id_externo from envio_etiquetas e
       join envios v on v.tenant_id = e.tenant_id and v.id = e.envio_id
     where v.pedido_id = $1 and v.estado <> 'cancelado' order by e.volume`,
    [pedidoId],
  );

/** Envios do pedido com a data da postagem, e o evento dela (etapa 6, fatia 2a). */
const postagens = (loja: Loja, pedidoId: string) =>
  consultar<{ marcado: boolean; dados: unknown }>(
    loja.id,
    `select v.postado_em is not null as marcado, o.dados from envios v
       left join outbox_eventos o on o.tenant_id = v.tenant_id and o.agregado_id = v.id and o.tipo = $2
     where v.pedido_id = $1`,
    [pedidoId, EVENTO_ENVIO_POSTADO],
  );

/** Eventos da etiqueta com falha, para o aviso ao lojista (etapa 6, fatia 4b). */
const falhas = async (loja: Loja) =>
  (
    await consultar<{ dados: unknown }>(
      loja.id,
      'select dados from outbox_eventos where tipo = $1 order by criado_em, id',
      [EVENTO_ENVIO_FALHOU],
    )
  ).map((e) => e.dados);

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
  contexto = app.get(ContextoRequisicao);
  envios = app.get(EnviosService, { strict: false });
});

afterEach(() => provedor.limpar());

afterAll(async () => {
  await app?.close();
  await poolApp?.end();
  await poolPlataforma?.end();
  await provedor?.fechar();
});

describe('etiqueta: compra', () => {
  it('compra, gera e imprime com a foto do frete; o carrinho leva remetente, comprador, conteúdo e a tag', async () => {
    const loja = await novaLoja();
    const pedidoId = await novoPedido(loja);
    expect((await detalhe(loja, pedidoId)).podeGerirEnvio).toBe(true);

    const resposta = await comprar(loja, pedidoId);
    expect(resposta.statusCode, resposta.body).toBe(202);
    expect(envioPainelSchema.parse(resposta.json())).toMatchObject({
      estado: 'solicitado',
      servicoId: '1',
      nome: 'PAC',
      transportadora: 'Correios',
      documento: { tipo: 'declaracao', finalChave: null },
      etiquetas: [{ volume: 0, estado: 'pendente', rastreio: null }],
    });
    const job = await evento(loja, EVENTO_ENVIO_SOLICITADO);
    // O evento leva só o id e a marca.
    expect(Object.keys(job.dados).sort()).toEqual(['envioId', 'marca']);
    expect(await processar(loja, job)).toBe('gerado');

    const [carrinho] = provedor.chamadasDe('cart');
    const enviado = carrinho!.corpo as Record<string, Record<string, unknown>>;
    expect(enviado.service).toBe(1);
    expect(enviado.from).toMatchObject({
      company_document: '11222333000181',
      postal_code: '01310100',
    });
    expect(enviado.from).not.toHaveProperty('state_register');
    expect(enviado.to).toMatchObject({
      name: 'Ana Souza',
      postal_code: CEP_DESTINO,
      complement: 'Ap 2',
    });
    expect(enviado.products).toEqual([
      { name: expect.stringContaining('Envio') as string, quantity: 2, unitary_value: 50 },
    ]);
    expect(enviado.options).toMatchObject({
      non_commercial: true,
      insurance_value: 50,
      tags: [{ tag: `${loja.id}:${job.agregadoId}:0`, url: null }],
    });
    expect(provedor.chamadasDe('checkout')).toHaveLength(1);
    expect(provedor.chamadasDe('generate')).toHaveLength(1);

    const { envio } = await detalhe(loja, pedidoId, loja.operador);
    expect(envio).toMatchObject({ estado: 'gerado', erroCodigo: null });
    expect(envio!.etiquetas[0]).toMatchObject({ estado: 'gerada' });
    expect(envio!.etiquetas[0]!.rastreio).toMatch(/^ME[0-9A-F]+BR$/);

    const impressao = await painel('POST', `/painel/pedidos/${pedidoId}/envio/impressao`, loja);
    expect(impressao.statusCode, impressao.body).toBe(200);
    expect(impressaoEnvioRespostaSchema.parse(impressao.json()).url).toMatch(
      new RegExp(`^${provedor.url}/imprimir/`),
    );
    // Auditoria só com códigos: nada do comprador nem a chave.
    const auditoria = await consultar<{ acao: string; dados: unknown }>(
      loja.id,
      'select acao, dados from auditoria_loja where alvo = $1 order by criado_em, id',
      [`pedido:${pedidoId}`],
    );
    expect(auditoria.map((a) => a.acao)).toEqual(['envio.solicitado', 'envio.gerado']);
    expect(JSON.stringify(auditoria)).not.toMatch(/Ana|20040002/);
  });

  it('NF-e: a chave vai ao carrinho com a inscrição estadual; o painel mostra só o final', async () => {
    const loja = await novaLoja();
    const pedidoId = await novoPedido(loja);
    const resposta = await comprar(loja, pedidoId, { documento: { tipo: 'nfe', chave: CHAVE } });
    expect(resposta.statusCode, resposta.body).toBe(202);
    expect(envioPainelSchema.parse(resposta.json()).documento).toEqual({
      tipo: 'nfe',
      finalChave: '0006',
    });
    expect(resposta.body).not.toContain(CHAVE);
    await processar(loja, await evento(loja, EVENTO_ENVIO_SOLICITADO));
    const enviado = provedor.chamadasDe('cart')[0]!.corpo as Record<
      string,
      Record<string, unknown>
    >;
    expect(enviado.options).toMatchObject({ non_commercial: false, invoice: { key: CHAVE } });
    expect(enviado.from).toMatchObject({ state_register: '123456789' });
    const [evt] = await consultar<{ dados: unknown }>(
      loja.id,
      'select dados from outbox_eventos where tipo = $1',
      [EVENTO_ENVIO_SOLICITADO],
    );
    expect(JSON.stringify(evt)).not.toContain(CHAVE);
  });

  it('pedido não pago: 409 nao_pago; chave da NF-e inválida: 400', async () => {
    const loja = await novaLoja();
    const pedidoId = await novoPedido(loja, { pago: false });
    expect(motivoDe(await comprar(loja, pedidoId))).toBe('nao_pago');
    expect((await detalhe(loja, pedidoId)).podeGerirEnvio).toBe(false);
    const invalida = await comprar(loja, pedidoId, {
      documento: { tipo: 'nfe', chave: `${CHAVE.slice(0, 43)}1` },
    });
    expect(invalida.statusCode).toBe(400);
  });

  it('dois cliques: um envio só; o segundo é envio_em_andamento e, depois de gerado, envio_existente', async () => {
    const loja = await novaLoja();
    const pedidoId = await novoPedido(loja);
    const [a, b] = await Promise.all([comprar(loja, pedidoId), comprar(loja, pedidoId)]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([202, 409]);
    expect(motivoDe(a.statusCode === 409 ? a : b)).toBe('envio_em_andamento');
    expect(await totalEnvios(loja, pedidoId)).toBe(1);
    await processar(loja, await evento(loja, EVENTO_ENVIO_SOLICITADO));
    expect(motivoDe(await comprar(loja, pedidoId))).toBe('envio_existente');
  });

  it('resposta perdida no checkout não compra de novo; no carrinho, a nova tentativa cria outro item (não pago)', async () => {
    const loja = await novaLoja();
    const pedidoId = await novoPedido(loja);
    expect((await comprar(loja, pedidoId)).statusCode).toBe(202);
    const job = await evento(loja, EVENTO_ENVIO_SOLICITADO);

    provedor.perder.add('cart');
    await expect(processar(loja, job)).rejects.toMatchObject({ repetivel: true });
    provedor.perder.add('checkout');
    await expect(processar(loja, job)).rejects.toMatchObject({ repetivel: true });
    // A compra aconteceu no provedor, mas a resposta se perdeu: a repetição consulta e só gera.
    expect(await processar(loja, job)).toBe('gerado');
    expect(provedor.chamadasDe('cart')).toHaveLength(2);
    expect(provedor.chamadasDe('checkout')).toHaveLength(1);
    const pagas = [...provedor.etiquetas.values()].filter((e) => e.status !== 'pending');
    expect(pagas).toHaveLength(1);
    // Evento repetido depois de gerado: nada a fazer.
    expect(await processar(loja, job)).toBe('ignorado');
    expect(provedor.chamadasDe('checkout')).toHaveLength(1);
  });

  it('saldo insuficiente: falhou sem recomprar a etiqueta já paga; a nova tentativa retoma o mesmo envio', async () => {
    const loja = await novaLoja();
    // O PAC empacota em dois volumes.
    provedor.volumesPac = 2;
    const pedidoId = await novoPedido(loja);
    expect((await comprar(loja, pedidoId)).statusCode).toBe(202);
    const antigo = await evento(loja, EVENTO_ENVIO_SOLICITADO);
    provedor.saldoPara = 1;
    expect(await processar(loja, antigo)).toBe('falhou');
    let { envio } = await detalhe(loja, pedidoId);
    expect(envio).toMatchObject({ estado: 'falhou', erroCodigo: 'saldo_insuficiente' });
    expect(envio!.etiquetas.map((e) => e.estado)).toEqual(['gerada', 'no_carrinho']);

    // Com etiqueta paga, o documento não muda.
    expect(
      motivoDe(await comprar(loja, pedidoId, { documento: { tipo: 'nfe', chave: CHAVE } })),
    ).toBe('envio_existente');
    provedor.saldoPara = null;
    const novamente = await comprar(loja, pedidoId);
    expect(novamente.statusCode, novamente.body).toBe(202);
    expect(envioPainelSchema.parse(novamente.json()).id).toBe(envio!.id);
    // O evento da tentativa anterior (marca antiga) não age.
    expect(await processar(loja, antigo)).toBe('ignorado');
    expect(await processar(loja, await evento(loja, EVENTO_ENVIO_SOLICITADO))).toBe('gerado');
    expect(provedor.chamadasDe('cart')).toHaveLength(2);
    // Uma compra recusada por saldo e uma por etiqueta: nenhuma comprada duas vezes.
    expect(provedor.chamadasDe('checkout')).toHaveLength(3);
    ({ envio } = await detalhe(loja, pedidoId));
    expect(envio!.etiquetas.map((e) => e.estado)).toEqual(['gerada', 'gerada']);
  });

  it('envio.falhou: um por pedido de compra; cancelamento recusado que volta a falhou não repete', async () => {
    const loja = await novaLoja();
    provedor.volumesPac = 2;
    const pedidoId = await novoPedido(loja);
    expect((await comprar(loja, pedidoId)).statusCode).toBe(202);
    provedor.saldoPara = 1;
    const job = await evento(loja, EVENTO_ENVIO_SOLICITADO);
    expect(await processar(loja, job)).toBe('falhou');
    expect(await processar(loja, job)).toBe('ignorado');
    const dados = { envioId: job.agregadoId, pedidoId };
    expect(await falhas(loja)).toEqual([dados]);

    provedor.recusarCancelamento = true;
    const cancelar = await painel('POST', `/painel/pedidos/${pedidoId}/envio/cancelar`, loja);
    expect(cancelar.statusCode, cancelar.body).toBe(202);
    expect(await processarCancelamento(loja)).toBe('voltou');
    expect((await detalhe(loja, pedidoId)).envio!.estado).toBe('falhou');
    expect(await falhas(loja)).toEqual([dados]);

    provedor.saldoPara = 0;
    expect((await comprar(loja, pedidoId)).statusCode).toBe(202);
    expect(await processar(loja, await evento(loja, EVENTO_ENVIO_SOLICITADO))).toBe('falhou');
    expect(await falhas(loja)).toEqual([dados, dados]);
  });

  it('nova tentativa com um volume já postado: não o recompra nem regride, e o envio fica postado', async () => {
    const loja = await novaLoja();
    provedor.volumesPac = 2;
    const pedidoId = await novoPedido(loja);
    expect((await comprar(loja, pedidoId)).statusCode).toBe(202);
    provedor.saldoPara = 1;
    const job = await evento(loja, EVENTO_ENVIO_SOLICITADO);
    expect(await processar(loja, job)).toBe('falhou');
    const [primeira] = await etiquetasDe(loja, pedidoId);
    provedor.postar(primeira!.id_externo!);
    // Envio que falhou: só a etiqueta avança (o lojista ainda tem um volume por comprar).
    const rastreio = app.get(RastreioEnviosService, { strict: false });
    expect(await naLojaDoJob(loja, () => rastreio.rastrear(job.agregadoId))).toBe('falhou');
    expect((await etiquetasDe(loja, pedidoId)).map((e) => e.estado)).toEqual([
      'postada',
      'no_carrinho',
    ]);
    provedor.saldoPara = null;
    expect((await comprar(loja, pedidoId)).statusCode).toBe(202);
    expect(await processar(loja, await evento(loja, EVENTO_ENVIO_SOLICITADO))).toBe('gerado');
    // Uma recusada por saldo e uma por etiqueta.
    expect(provedor.chamadasDe('checkout')).toHaveLength(3);
    const { envio } = await detalhe(loja, pedidoId);
    expect(envio!.estado).toBe('postado');
    expect(envio!.etiquetas.map((e) => e.estado)).toEqual(['postada', 'gerada']);
    expect(await postagens(loja, pedidoId)).toEqual([
      { marcado: true, dados: { envioId: envio!.id, pedidoId } },
    ]);
  });

  it('recusa definitiva com a etiqueta paga: grava o estado real e a nova tentativa não compra de novo', async () => {
    const loja = await novaLoja();
    const pedidoId = await novoPedido(loja);
    expect((await comprar(loja, pedidoId)).statusCode).toBe(202);
    provedor.pagarERecusar = true;
    expect(await processar(loja, await evento(loja, EVENTO_ENVIO_SOLICITADO))).toBe('falhou');
    let { envio } = await detalhe(loja, pedidoId);
    expect(envio!.etiquetas.map((e) => e.estado)).toEqual(['comprada']);

    // Etiqueta no provedor: o documento não muda e o mesmo envio é retomado.
    expect(
      motivoDe(await comprar(loja, pedidoId, { documento: { tipo: 'nfe', chave: CHAVE } })),
    ).toBe('envio_existente');
    const novamente = await comprar(loja, pedidoId);
    expect(novamente.statusCode, novamente.body).toBe(202);
    expect(envioPainelSchema.parse(novamente.json()).id).toBe(envio!.id);
    expect(await processar(loja, await evento(loja, EVENTO_ENVIO_SOLICITADO))).toBe('gerado');
    expect(provedor.chamadasDe('cart')).toHaveLength(1);
    expect(provedor.chamadasDe('checkout')).toHaveLength(1);
    ({ envio } = await detalhe(loja, pedidoId));
    expect(envio!.etiquetas.map((e) => e.estado)).toEqual(['gerada']);
  });

  it('trava perdida no meio da compra: para antes de pagar, e a repetição usa o mesmo carrinho', async () => {
    const loja = await novaLoja();
    const pedidoId = await novoPedido(loja);
    expect((await comprar(loja, pedidoId)).statusCode).toBe(202);
    const job = await evento(loja, EVENTO_ENVIO_SOLICITADO);
    const redis = app.get<Redis>(REDIS);
    const trava = chaveRedisDaLoja(loja.id, 'envio-trava', job.agregadoId);
    // A trava venceu e outro processo a pegou enquanto o carrinho respondia.
    provedor.antesDaEtiqueta = async (rota) => {
      if (rota === 'cart') await redis.set(trava, 'outro-processo', 'PX', 60_000);
    };
    await expect(processar(loja, job)).rejects.toMatchObject({
      codigo: 'envio_concorrente',
      repetivel: true,
    });
    expect(provedor.chamadasDe('checkout')).toHaveLength(0);
    // Enquanto o outro processo a segura, nada acontece.
    provedor.antesDaEtiqueta = null;
    await expect(processar(loja, job)).rejects.toMatchObject({ repetivel: true });
    await redis.del(trava);
    expect(await processar(loja, job)).toBe('gerado');
    expect(provedor.chamadasDe('cart')).toHaveLength(1);
    expect(provedor.chamadasDe('checkout')).toHaveLength(1);
  });

  it('envio que mudou no meio da compra (cancelado de fora): não paga a etiqueta', async () => {
    const loja = await novaLoja();
    const pedidoId = await novoPedido(loja);
    expect((await comprar(loja, pedidoId)).statusCode).toBe(202);
    const job = await evento(loja, EVENTO_ENVIO_SOLICITADO);
    provedor.antesDaEtiqueta = async (rota) => {
      if (rota === 'cart') {
        await consultar(loja.id, "update envios set estado = 'falhou' where id = $1", [
          job.agregadoId,
        ]);
      }
    };
    await expect(processar(loja, job)).rejects.toMatchObject({ codigo: 'envio_mudou' });
    expect(provedor.chamadasDe('checkout')).toHaveLength(0);
  });

  it('volume com etiqueta cancelada de fora: falhou, a nova tentativa é recusada e o cancelamento libera o pedido', async () => {
    const loja = await novaLoja();
    provedor.volumesPac = 2;
    const pedidoId = await novoPedido(loja);
    expect((await comprar(loja, pedidoId)).statusCode).toBe(202);
    provedor.saldoPara = 1;
    expect(await processar(loja, await evento(loja, EVENTO_ENVIO_SOLICITADO))).toBe('falhou');
    const [, segunda] = await etiquetasDe(loja, pedidoId);
    provedor.etiquetas.get(segunda!.id_externo!)!.status = 'canceled';
    provedor.saldoPara = null;
    expect((await comprar(loja, pedidoId)).statusCode).toBe(202);
    expect(await processar(loja, await evento(loja, EVENTO_ENVIO_SOLICITADO))).toBe('falhou');
    const { envio } = await detalhe(loja, pedidoId);
    expect(envio).toMatchObject({ estado: 'falhou', erroCodigo: 'etiqueta_cancelada' });
    expect(envio!.etiquetas.map((e) => e.estado)).toEqual(['gerada', 'cancelada']);
    expect(motivoDe(await comprar(loja, pedidoId))).toBe('envio_existente');

    const cancelamento = await painel('POST', `/painel/pedidos/${pedidoId}/envio/cancelar`, loja);
    expect(cancelamento.statusCode, cancelamento.body).toBe(202);
    expect(await processarCancelamento(loja)).toBe('cancelado');
    expect((await comprar(loja, pedidoId)).statusCode).toBe(202);
    expect(await totalEnvios(loja, pedidoId)).toBe(2);
  });

  it('pedido em contingência exige serviço: cotação nova só com serviços que geram etiqueta, serviço sem volumes ou sumido é recusado', async () => {
    const loja = await novaLoja();
    const pedidoId = await novoPedido(loja, { contingencia: true });
    expect(motivoDe(await comprar(loja, pedidoId))).toBe('servico_obrigatorio');

    const opcoes = await painel('POST', `/painel/pedidos/${pedidoId}/envio/opcoes`, loja);
    expect(opcoes.statusCode, opcoes.body).toBe(200);
    // .Package e SEDEX não devolvem pacotes no falso: sem volumes, fora da lista. Os volumes não
    // saem na resposta.
    expect(opcoesEnvioRespostaSchema.parse(opcoes.json()).opcoes.map((o) => o.id)).toEqual(['1']);
    for (const opcao of opcoes.json<{ opcoes: object[] }>().opcoes) {
      expect(Object.keys(opcao).sort()).toEqual([
        'id',
        'nome',
        'prazoDias',
        'transportadora',
        'valorCentavos',
      ]);
    }
    expect(motivoDe(await comprar(loja, pedidoId, { ...DECLARACAO, servicoId: '99' }))).toBe(
      'servico_indisponivel',
    );
    // O .Package não devolve pacotes: sem volumes, sem etiqueta.
    expect(motivoDe(await comprar(loja, pedidoId, { ...DECLARACAO, servicoId: '3' }))).toBe(
      'servico_indisponivel',
    );
    const resposta = await comprar(loja, pedidoId, { ...DECLARACAO, servicoId: '1' });
    expect(resposta.statusCode, resposta.body).toBe(202);
    expect(envioPainelSchema.parse(resposta.json())).toMatchObject({ servicoId: '1', nome: 'PAC' });
    expect(await processar(loja, await evento(loja, EVENTO_ENVIO_SOLICITADO))).toBe('gerado');

    // Provedor fora do ar: a cotação nova responde 503 (a contingência não gera etiqueta).
    provedor.cotacao = 'fora_do_ar';
    const outro = await novoPedido(loja, { contingencia: true });
    provedor.cotacao = 'fora_do_ar';
    const fora = await painel('POST', `/painel/pedidos/${outro}/envio/opcoes`, loja);
    expect(fora.statusCode, fora.body).toBe(503);
  });
});

describe('etiqueta: cancelamento', () => {
  it('cancelar devolve o saldo e o pedido pode comprar de novo', async () => {
    const loja = await novaLoja();
    const pedidoId = await novoPedido(loja);
    await comprarEProcessar(loja, pedidoId);
    const resposta = await painel('POST', `/painel/pedidos/${pedidoId}/envio/cancelar`, loja);
    expect(resposta.statusCode, resposta.body).toBe(202);
    expect(envioPainelSchema.parse(resposta.json()).estado).toBe('cancelamento_solicitado');
    expect(await processarCancelamento(loja)).toBe('cancelado');
    expect(await processarCancelamento(loja)).toBe('ignorado');
    expect(provedor.chamadasDe('cancel')).toHaveLength(1);
    const { envio, podeGerirEnvio } = await detalhe(loja, pedidoId);
    expect(envio).toMatchObject({ estado: 'cancelado', etiquetas: [{ estado: 'cancelada' }] });
    expect(podeGerirEnvio).toBe(true);
    expect(motivoDe(await painel('POST', `/painel/pedidos/${pedidoId}/envio/cancelar`, loja))).toBe(
      'nao_cancelavel',
    );

    await comprarEProcessar(loja, pedidoId);
    expect(await totalEnvios(loja, pedidoId)).toBe(2);
    expect((await detalhe(loja, pedidoId)).envio!.estado).toBe('gerado');
  });

  it('cancelamento recusado (já postada): o envio fica postado, com o código', async () => {
    const loja = await novaLoja();
    const pedidoId = await novoPedido(loja);
    await comprarEProcessar(loja, pedidoId);
    const [etiqueta] = await etiquetasDe(loja, pedidoId);
    provedor.postar(etiqueta!.id_externo!);
    expect(
      (await painel('POST', `/painel/pedidos/${pedidoId}/envio/cancelar`, loja)).statusCode,
    ).toBe(202);
    expect(await processarCancelamento(loja)).toBe('voltou');
    expect((await detalhe(loja, pedidoId)).envio).toMatchObject({
      estado: 'postado',
      etiquetas: [{ estado: 'postada' }],
      erroCodigo: 'cancelamento_recusado',
    });
    expect(await postagens(loja, pedidoId)).toEqual([
      { marcado: true, dados: { envioId: expect.any(String) as string, pedidoId } },
    ]);
    // Recusa do provedor (422) também volta.
    const outro = await novoPedido(loja);
    await comprarEProcessar(loja, outro);
    provedor.recusarCancelamento = true;
    await painel('POST', `/painel/pedidos/${outro}/envio/cancelar`, loja);
    expect(await processarCancelamento(loja)).toBe('voltou');
    expect((await detalhe(loja, outro)).envio).toMatchObject({
      estado: 'gerado',
      erroCodigo: 'cancelamento_recusado',
    });
    expect(await postagens(loja, outro)).toEqual([{ marcado: false, dados: null }]);
  });
});

describe('etiqueta: acesso, isolamento e varredura', () => {
  it('operador recebe 403 em todas as rotas e vê o envio; gerente compra', async () => {
    const loja = await novaLoja();
    const pedidoId = await novoPedido(loja);
    for (const rota of ['envio', 'envio/opcoes', 'envio/impressao', 'envio/cancelar']) {
      const r = await painel(
        'POST',
        `/painel/pedidos/${pedidoId}/${rota}`,
        loja,
        DECLARACAO,
        loja.operador,
      );
      expect(r.statusCode, rota).toBe(403);
    }
    // Sem a permissão, o painel não oferece a compra.
    expect((await detalhe(loja, pedidoId, loja.operador)).podeGerirEnvio).toBe(false);
    expect((await detalhe(loja, pedidoId, loja.gerente)).podeGerirEnvio).toBe(true);
    expect((await comprar(loja, pedidoId, DECLARACAO, loja.gerente)).statusCode).toBe(202);
    expect((await detalhe(loja, pedidoId, loja.operador)).envio!.estado).toBe('solicitado');
  });

  it('outra loja não vê nem mexe no envio, e o evento com a loja trocada não acha nada', async () => {
    const [a, b] = [await novaLoja(), await novaLoja()];
    const pedidoId = await novoPedido(a);
    expect((await comprar(a, pedidoId)).statusCode).toBe(202);
    const job = await evento(a, EVENTO_ENVIO_SOLICITADO);
    // Dono da B com o pedido da A, na loja B: 404.
    for (const rota of ['envio', 'envio/cancelar', 'envio/impressao']) {
      const r = await painel('POST', `/painel/pedidos/${pedidoId}/${rota}`, b, DECLARACAO);
      expect(r.statusCode, rota).toBe(404);
    }
    const linhas = await consultar(b.id, 'select id from envios where pedido_id = $1', [pedidoId]);
    const etiquetas = await consultar(b.id, 'select id from envio_etiquetas where envio_id = $1', [
      job.agregadoId,
    ]);
    expect([linhas.length, etiquetas.length]).toEqual([0, 0]);
    expect(await processar(b, { ...job, tenantId: b.id })).toBe('ignorado');
    expect(provedor.chamadasDe('cart')).toHaveLength(0);
  });

  it('a varredura devolve só loja e id dos envios parados; a reconsulta marca a falha sem comprar', async () => {
    const loja = await novaLoja();
    const pedidoId = await novoPedido(loja);
    expect((await comprar(loja, pedidoId)).statusCode).toBe(202);
    const job = await evento(loja, EVENTO_ENVIO_SOLICITADO);
    // A fila esgotou depois do carrinho (resposta perdida na compra).
    provedor.perder.add('checkout');
    await expect(processar(loja, job)).rejects.toMatchObject({ repetivel: true });
    await consultar(
      loja.id,
      "update envios set solicitado_em = now() - interval '20 minutes' where id = $1",
      [job.agregadoId],
    );
    const parados = await app.get(VarredorPedidos, { strict: false }).enviosAReconsultar(1000);
    const meu = parados.find((p) => p.envioId === job.agregadoId);
    expect(meu).toEqual({ tenantId: loja.id, envioId: job.agregadoId });
    expect(Object.keys(meu!).sort()).toEqual(['envioId', 'tenantId']);

    // Paga no provedor, não gerada: a reconsulta grava o que viu e marca a falha, sem gerar.
    const chamadas = provedor.chamadas.length;
    expect(await naLojaDoJob(loja, () => envios.reconsultar(job.agregadoId))).toBe('falhou');
    expect(provedor.chamadas.slice(chamadas).every((c) => c.metodo === 'GET')).toBe(true);
    const { envio } = await detalhe(loja, pedidoId);
    expect(envio).toMatchObject({
      estado: 'falhou',
      erroCodigo: 'sem_confirmacao',
      etiquetas: [{ estado: 'comprada' }],
    });
    // Nova tentativa: retoma e só gera (a compra não se repete).
    expect((await comprar(loja, pedidoId)).statusCode).toBe(202);
    expect(await processar(loja, await evento(loja, EVENTO_ENVIO_SOLICITADO))).toBe('gerado');
    expect(provedor.chamadasDe('checkout')).toHaveLength(1);
  });
});

describe('cancelar o pedido e a etiqueta (etapa 5, fatia 9a)', () => {
  /** Pedido pago de verdade: reservas baixadas e um pagamento aprovado do provedor falso. */
  async function pedidoComPagamento(loja: Loja): Promise<string> {
    const pedidoId = await novoPedido(loja, { pago: false });
    await consultar(
      loja.id,
      `insert into pagamentos (tenant_id, pedido_id, provedor, chave_idempotencia, id_externo,
         metodo, valor_centavos, status)
       select tenant_id, id, 'falso', gen_random_uuid(), $2, 'pix', total_centavos, 'aprovado'
       from pedidos where id = $1`,
      [pedidoId, randomUUID()],
    );
    await executarTransacao(poolApp, loja.id, (tx) =>
      app.get(PedidosService, { strict: false }).transicionar(tx, loja.id, pedidoId, 'pago'),
    );
    return pedidoId;
  }
  const cancelarPedido = (loja: Loja, pedidoId: string) =>
    painel('POST', `/painel/pedidos/${pedidoId}/cancelar`, loja);

  it('ao mesmo tempo, só um vence', async () => {
    const loja = await novaLoja();
    for (let i = 0; i < 4; i++) {
      const pedidoId = await pedidoComPagamento(loja);
      const [compra, cancelamento] = await Promise.all([
        comprar(loja, pedidoId),
        cancelarPedido(loja, pedidoId),
      ]);
      const { status, envio } = await detalhe(loja, pedidoId);
      if (cancelamento.statusCode === 202) {
        expect(motivoDe(compra)).toBe('nao_pago');
        expect({ status, envio }).toEqual({ status: 'cancelado', envio: null });
      } else {
        expect(cancelamento.statusCode, cancelamento.body).toBe(409);
        expect(cancelamentoConflitoSchema.parse(cancelamento.json()).motivo).toBe('etiqueta_ativa');
        expect(compra.statusCode, compra.body).toBe(202);
        expect({ status, estado: envio?.estado }).toEqual({ status: 'pago', estado: 'solicitado' });
      }
    }
  });

  it('com a etiqueta gerada recusa; depois de cancelar a etiqueta, cancela o pedido', async () => {
    const loja = await novaLoja();
    const pedidoId = await pedidoComPagamento(loja);
    await comprarEProcessar(loja, pedidoId);
    const recusa = await cancelarPedido(loja, pedidoId);
    expect(recusa.statusCode, recusa.body).toBe(409);
    expect(cancelamentoConflitoSchema.parse(recusa.json()).motivo).toBe('etiqueta_ativa');

    const etiqueta = await painel('POST', `/painel/pedidos/${pedidoId}/envio/cancelar`, loja);
    expect(etiqueta.statusCode, etiqueta.body).toBe(202);
    expect(await processarCancelamento(loja)).toBe('cancelado');
    const resposta = await cancelarPedido(loja, pedidoId);
    expect(resposta.statusCode, resposta.body).toBe(202);
    expect((await detalhe(loja, pedidoId)).status).toBe('cancelado');
  });
});
