import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  autorizacaoFreteRespostaSchema,
  listaPedidosPainelRespostaSchema,
  pedidoDetalhePainelSchema,
} from '@ecommerce/contratos';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  carregarConfiguracao,
  CONFIGURACAO,
  type Configuracao,
} from '../../src/config/configuracao.js';
import { BancoLoja } from '../../src/infra/banco/banco-loja.service.js';
import { VarredorPedidos } from '../../src/infra/banco/varredor-pedidos.service.js';
import { ContextoRequisicao } from '../../src/infra/contexto/contexto.js';
import { TAREFA_RASTREAR_ENVIO } from '../../src/infra/filas/filas.js';
import { executarJobDaLoja } from '../../src/infra/filas/job-da-loja.js';
import { EnvioRastreioConsumidor } from '../../src/modules/frete/envio-rastreio.consumidor.js';
import {
  EVENTO_ENVIO_ENTREGUE,
  EVENTO_ENVIO_FALHOU,
  EVENTO_ENVIO_NAO_ENTREGUE,
  EVENTO_ENVIO_POSTADO,
  EVENTO_ENVIO_RASTREIO,
} from '../../src/modules/frete/envios.js';
import { EnviosService } from '../../src/modules/frete/envios.service.js';
import { registrarFatoEnvio } from '../../src/modules/frete/fato-envio.js';
import { RastreioEnviosService } from '../../src/modules/frete/rastreio-envios.service.js';
import { TarefasRenovacao } from '../../src/modules/frete/tarefas-renovacao.js';
import { PedidosService } from '../../src/modules/pedidos/pedidos.service.js';
import { comoLojista, criarApp } from '../apoio/app.js';
import { naLoja } from '../apoio/banco.js';
import {
  APLICATIVO_FALSO,
  assinarWebhook,
  type EtiquetaFalsa,
  MelhorEnvioFalso,
} from '../apoio/melhor-envio-falso.js';
import { ipAleatorio } from '../apoio/vitrine.js';

// Rastreio do Melhor Envio (etapa 5, fatia 8e-a; decisão 0009), contra o servidor falso. Os envios
// nascem direto no banco, já com etiqueta: a compra é de envios.e2e.spec.
const ROTA = '/webhooks/frete/melhor_envio';
const CARRINHO = 'c'.repeat(64);

interface Loja {
  id: string;
  dono: string;
}
interface Envio {
  id: string;
  pedidoId: string;
  /** Ids no provedor, por volume. */
  etiquetas: string[];
}

let provedor: MelhorEnvioFalso;
let app: NestFastifyApplication;
let poolApp: pg.Pool;
let poolPlataforma: pg.Pool;
let contexto: ContextoRequisicao;
let rastreio: RastreioEnviosService;
let numero = 0;

const consultar = <T extends pg.QueryResultRow>(loja: Loja, sql: string, valores: unknown[] = []) =>
  naLoja(poolApp, loja.id, async (c) => (await c.query<T>(sql, valores)).rows);

function painel(metodo: 'GET' | 'POST', url: string, loja: Loja, payload?: object) {
  return app.inject({
    method: metodo,
    url,
    headers: comoLojista(loja.dono, loja.id),
    ...(payload && { payload }),
  });
}

/** Loja com o Melhor Envio conectado e ativo. */
async function novaLoja(): Promise<Loja> {
  const { rows } = await poolPlataforma.query<{ id: string }>(
    `insert into tenants (nome, subdominio, documento, status)
     values ('Loja Rastreio', $1, '11222333000181', 'ativa') returning id`,
    [`rastreio-${randomUUID().slice(0, 8)}`],
  );
  const loja = { id: rows[0]!.id, dono: randomUUID() };
  await poolPlataforma.query('insert into usuarios_lojista (id, nome, email) values ($1, $2, $3)', [
    loja.dono,
    'Dono',
    `${loja.dono}@teste.local`,
  ]);
  await naLoja(poolPlataforma, loja.id, (c) =>
    c.query("insert into membros_loja (tenant_id, usuario_id, papel) values ($1, $2, 'dono')", [
      loja.id,
      loja.dono,
    ]),
  );
  const me = '/painel/integracoes/frete/melhor_envio';
  const autorizar = await painel('POST', `${me}/autorizar`, loja, { ambiente: 'sandbox' });
  const { url } = autorizacaoFreteRespostaSchema.parse(autorizar.json());
  const concluir = await painel('POST', `${me}/concluir`, loja, {
    code: provedor.autorizar(),
    state: new URL(url).searchParams.get('state')!,
  });
  expect(concluir.statusCode, concluir.body).toBe(200);
  await consultar(
    loja,
    "update integracoes_loja set status_conexao = 'ok', testada_em = now(), ativa = true",
  );
  return loja;
}

async function novoPedido(loja: Loja, status = 'pago'): Promise<string> {
  const [pedido] = await consultar<{ id: string }>(
    loja,
    `insert into pedidos (tenant_id, numero, status, metodo_pagamento, subtotal_centavos,
       frete_centavos, total_centavos, cliente_email, cliente_nome, cliente_cpf, cliente_telefone,
       endereco_entrega, chave_idempotencia, hash_corpo, carrinho_resumo, expira_em, pago_em)
     values ($1, $2, $3, 'pix', 100, 0, 100, 'ana@exemplo.com', 'Ana Souza', '52998224725',
       '21987654321', $4, gen_random_uuid(), repeat('a', 64), $5, now(),
       case when $3 = 'pago' then now() end)
     returning id`,
    [
      loja.id,
      ++numero,
      status,
      {
        cep: '20040002',
        logradouro: 'Rua da Entrega',
        numero: '7',
        bairro: 'Centro',
        cidade: 'Rio de Janeiro',
        uf: 'RJ',
      },
      CARRINHO,
    ],
  );
  await consultar(
    loja,
    `insert into pedido_itens (tenant_id, pedido_id, variacao_id, produto_nome, variacao_descricao,
       preco_unitario_centavos, quantidade, total_centavos)
     values ($1, $2, $3, 'Camiseta', 'M', 100, 1, 100)`,
    [loja.id, pedido!.id, await variacaoDa(loja)],
  );
  return pedido!.id;
}

const variacoes = new Map<string, string>();
async function variacaoDa(loja: Loja): Promise<string> {
  const pronta = variacoes.get(loja.id);
  if (pronta) return pronta;
  const produto = await painel('POST', '/painel/produtos', loja, {
    nome: `Camiseta ${randomUUID().slice(0, 8)}`,
    status: 'rascunho',
    variacoes: [{ custoCentavos: 10, precoCentavos: 100, estoqueInicial: 1 }],
  });
  expect(produto.statusCode, produto.body).toBe(201);
  const { id } = produto.json<{ variacoes: { id: string }[] }>().variacoes[0]!;
  variacoes.set(loja.id, id);
  return id;
}

/** Envio com as etiquetas geradas, no banco e no provedor (com a tag que a compra grava). */
async function novoEnvio(loja: Loja, { volumes = 1, estado = 'gerado' } = {}): Promise<Envio> {
  const pedidoId = await novoPedido(loja);
  const [envio] = await consultar<{ id: string }>(
    loja,
    `insert into envios (tenant_id, pedido_id, provedor, servico_id, nome, transportadora, volumes,
       documento_tipo, estado, solicitado_em)
     values ($1, $2, 'melhor_envio', '1', 'PAC', 'Correios', '[]', 'declaracao', $3, now())
     returning id`,
    [loja.id, pedidoId, estado],
  );
  const etiquetas = Array.from({ length: volumes }, () => randomUUID());
  for (const [volume, id] of etiquetas.entries()) {
    provedor.etiquetas.set(id, {
      status: 'generated',
      tracking: null,
      selfTracking: `ME${volume}BR`,
      protocol: `ORD-${volume}`,
      corpo: { options: { tags: [{ tag: `${loja.id}:${envio!.id}:${volume}`, url: null }] } },
    });
    await consultar(
      loja,
      `insert into envio_etiquetas (tenant_id, envio_id, volume, id_externo, estado)
       values ($1, $2, $3, $4, 'gerada')`,
      [loja.id, envio!.id, volume, id],
    );
  }
  return { id: envio!.id, pedidoId, etiquetas };
}

const mudar = (id: string, status: EtiquetaFalsa['status']) => {
  provedor.etiquetas.get(id)!.status = status;
};

function enviar(corpo: string, assinatura: string | undefined, ip = ipAleatorio()) {
  return app.inject({
    method: 'POST',
    url: ROTA,
    remoteAddress: ip,
    headers: {
      'content-type': 'application/json',
      ...(assinatura !== undefined && { 'x-me-signature': assinatura }),
    },
    payload: corpo,
  });
}

/** Aviso assinado; confere o 200. */
async function avisar(id: string, evento: string, mudancas?: Record<string, unknown>) {
  const { corpo, assinatura } = provedor.webhook(id, evento, mudancas);
  const resposta = await enviar(corpo, assinatura);
  expect(resposta.statusCode, resposta.body).toBe(200);
  expect(resposta.json()).toEqual({ recebido: true });
}

const gravados = async (loja: Loja) => ({
  webhooks: await consultar<{ evento_externo_id: string; corpo: unknown }>(
    loja,
    'select evento_externo_id, corpo from webhooks_recebidos order by recebido_em',
  ),
  eventos: await consultar<{ id: string; agregado_id: string; dados: Record<string, unknown> }>(
    loja,
    'select id, agregado_id, dados from outbox_eventos where tipo = $1 order by criado_em, id',
    [EVENTO_ENVIO_RASTREIO],
  ),
});

/** Datas da postagem e da entrega e os eventos delas, para os e-mails (etapa 6, fatia 2a). */
const entregaDe = async (loja: Loja, envio: Envio) => ({
  datas: (
    await consultar<{ postado_em: Date | null; entregue_em: Date | null }>(
      loja,
      'select postado_em, entregue_em from envios where id = $1',
      [envio.id],
    )
  )[0]!,
  eventos: await consultar<{ tipo: string; dados: unknown }>(
    loja,
    `select tipo, dados from outbox_eventos where agregado_id = $1 and tipo in ($2, $3)
     order by criado_em, id`,
    [envio.id, EVENTO_ENVIO_POSTADO, EVENTO_ENVIO_ENTREGUE],
  ),
});

/** Quantos eventos do tipo o envio gravou (avisos ao lojista; etapa 6, fatia 4b). */
const quantos = async (loja: Loja, envio: Envio, tipo: string) =>
  (
    await consultar(loja, 'select dados from outbox_eventos where agregado_id = $1 and tipo = $2', [
      envio.id,
      tipo,
    ])
  ).length;

const noJob = <T>(loja: Loja, fn: () => Promise<T>) =>
  executarJobDaLoja(contexto, { tenantId: loja.id }, null, fn);
const rastrear = (loja: Loja, envio: Envio) => noJob(loja, () => rastreio.rastrear(envio.id));

/** O worker trata o último aviso gravado. */
async function tratarUltimo(loja: Loja) {
  const evento = (await gravados(loja)).eventos.at(-1)!;
  return noJob(loja, () =>
    new EnvioRastreioConsumidor(rastreio).rastrear({
      tenantId: loja.id,
      eventoId: evento.id,
      tipo: EVENTO_ENVIO_RASTREIO,
      agregadoId: evento.agregado_id,
      dados: evento.dados,
    }),
  );
}

async function detalhe(loja: Loja, envio: Envio) {
  const resposta = await painel('GET', `/painel/pedidos/${envio.pedidoId}`, loja);
  expect(resposta.statusCode, resposta.body).toBe(200);
  return pedidoDetalhePainelSchema.parse(resposta.json());
}
const estados = async (loja: Loja, envio: Envio) => {
  const { envio: lido } = await detalhe(loja, envio);
  return [lido!.estado, ...lido!.etiquetas.map((e) => e.estado)];
};

const doComprador = (loja: Loja, envio: Envio) =>
  noJob(loja, () =>
    app
      .get(BancoLoja, { strict: false })
      .transacao((tx) =>
        app
          .get(PedidosService, { strict: false })
          .buscarDoCarrinho(tx, loja.id, envio.pedidoId, CARRINHO),
      ),
  );

beforeAll(async () => {
  provedor = await MelhorEnvioFalso.iniciar();
  const config = carregarConfiguracao({
    ...process.env,
    LOG_LEVEL: 'silent',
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
  rastreio = app.get(RastreioEnviosService, { strict: false });
});

afterEach(() => provedor.limpar());

afterAll(async () => {
  await app?.close();
  await poolApp?.end();
  await poolPlataforma?.end();
  await provedor?.fechar();
});

describe('webhook de rastreio', () => {
  it('assinatura errada não grava nada; as falhas chegam ao 429 e a válida do mesmo IP continua passando', async () => {
    const loja = await novaLoja();
    const envio = await novoEnvio(loja);
    const { corpo, assinatura } = provedor.webhook(envio.etiquetas[0]!, 'posted');
    const ip = ipAleatorio();
    for (const errada of [undefined, '', 'x', assinarWebhook(corpo, 'outro-segredo')]) {
      expect((await enviar(corpo, errada, ip)).statusCode).toBe(401);
    }
    // Corpo trocado depois de assinado.
    expect((await enviar(corpo.replace('posted', 'delivered'), assinatura, ip)).statusCode).toBe(
      401,
    );
    for (let i = 5; i < 30; i++) expect((await enviar(corpo, 'x', ip)).statusCode).toBe(401);
    expect((await enviar(corpo, 'x', ip)).statusCode).toBe(429);
    expect(await gravados(loja)).toEqual({ webhooks: [], eventos: [] });
    expect((await enviar(corpo, assinatura, ip)).statusCode).toBe(200);
    expect((await gravados(loja)).eventos).toHaveLength(1);
  });

  it('postado → entregue: painel e comprador veem a situação e o código, sem dado pessoal', async () => {
    const loja = await novaLoja();
    const envio = await novoEnvio(loja);
    const [id] = envio.etiquetas;
    expect((await doComprador(loja, envio))!.envio).toBeNull();

    mudar(id!, 'posted');
    await avisar(id!, 'posted');
    const { webhooks, eventos } = await gravados(loja);
    // Só o aviso normalizado; o evento leva só o id do envio.
    expect(webhooks).toEqual([
      {
        evento_externo_id: `${id}:posted`,
        corpo: { evento: 'posted', idExterno: id, envioId: envio.id, volume: 0 },
      },
    ]);
    expect(eventos[0]!.dados).toEqual({ envioId: envio.id });
    expect(await tratarUltimo(loja)).toBe('postado');
    const visto = await detalhe(loja, envio);
    expect(visto.envioEstado).toBe('postado');
    expect(visto.envio!.etiquetas[0]).toMatchObject({
      estado: 'postada',
      rastreio: 'ME0BR',
      urlRastreio: 'https://www.melhorrastreio.com.br/rastreio/ME0BR',
      protocolo: 'ORD-0',
    });

    // O código da transportadora chega depois e substitui o do Melhor Envio.
    provedor.etiquetas.get(id!)!.tracking = 'AA123BR';
    mudar(id!, 'delivered');
    await avisar(id!, 'delivered');
    expect(await tratarUltimo(loja)).toBe('entregue');
    const comprador = (await doComprador(loja, envio))!;
    expect(comprador.envio).toEqual({
      situacao: 'entregue',
      transportadora: 'Correios',
      rastreios: [{ codigo: 'AA123BR', url: 'https://www.melhorrastreio.com.br/rastreio/AA123BR' }],
    });
    expect(JSON.stringify(comprador)).not.toMatch(/Ana|20040002|Entrega|ORD-/);

    const auditoria = await consultar<{ acao: string; ator_tipo: string }>(
      loja,
      "select acao, ator_tipo from auditoria_loja where acao like 'envio.%' order by criado_em, id",
    );
    expect(auditoria.map((a) => [a.acao, a.ator_tipo])).toEqual([
      ['envio.postado', 'sistema'],
      ['envio.entregue', 'sistema'],
    ]);
  });

  it('evento repetido grava uma vez; fora de ordem não regride; vale a consulta, não o aviso', async () => {
    const loja = await novaLoja();
    const envio = await novoEnvio(loja);
    const [id] = envio.etiquetas;
    mudar(id!, 'posted');
    // O aviso diz "entregue", o provedor diz "postado".
    await avisar(id!, 'delivered');
    await avisar(id!, 'delivered');
    let lidos = await gravados(loja);
    expect([lidos.webhooks.length, lidos.eventos.length]).toEqual([1, 1]);
    expect(await tratarUltimo(loja)).toBe('postado');
    expect(await estados(loja, envio)).toEqual(['postado', 'postada']);

    mudar(id!, 'undelivered');
    expect(await rastrear(loja, envio)).toBe('nao_entregue');
    mudar(id!, 'delivered');
    expect(await rastrear(loja, envio)).toBe('entregue');
    // Aviso atrasado, com a consulta respondendo um estado antigo.
    mudar(id!, 'posted');
    await avisar(id!, 'posted');
    lidos = await gravados(loja);
    expect(lidos.eventos).toHaveLength(2);
    expect(await tratarUltimo(loja)).toBe('ignorado');
    expect(await estados(loja, envio)).toEqual(['entregue', 'entregue']);
  });

  it('tag de outra loja, etiqueta desconhecida, evento sem interesse e corpo de teste: 200 sem gravar', async () => {
    const [a, b] = [await novaLoja(), await novaLoja()];
    const [daA, daB] = [await novoEnvio(a), await novoEnvio(b)];
    const id = daA.etiquetas[0]!;
    const tags = (tag: unknown) => ({ tags: [{ tag, url: null }] });
    // A etiqueta da A com a tag da B, e misturas das duas.
    await avisar(id, 'posted', tags(`${b.id}:${daB.id}:0`));
    await avisar(id, 'posted', tags(`${b.id}:${daA.id}:0`));
    await avisar(id, 'posted', tags(`${a.id}:${daA.id}:1`));
    await avisar(id, 'posted', tags(`${randomUUID()}:${daA.id}:0`));
    await avisar(id, 'posted', { id: randomUUID() });
    await avisar(id, 'posted', { tags: null });
    await avisar(id, 'posted', tags('qualquer coisa'));
    await avisar(id, 'posted', tags(7));
    await avisar(id, 'generated');
    for (const corpo of ['{}', '[]', '{"event":"ping"}', '{"event":"order.posted","data":null}']) {
      expect((await enviar(corpo, assinarWebhook(corpo))).statusCode, corpo).toBe(200);
    }
    for (const loja of [a, b]) {
      expect(await gravados(loja)).toEqual({ webhooks: [], eventos: [] });
    }
    // O evento da A tratado no contexto da B não acha nada.
    mudar(id, 'posted');
    expect(await rastrear(b, daA)).toBe('ignorado');
    expect(provedor.chamadasDe('orders')).toHaveLength(0);
    expect(await estados(a, daA)).toEqual(['gerado', 'gerada']);
  });
});

describe('rastreio: eventos da postagem e da entrega', () => {
  it('postado e entregue gravam a data e um evento cada; consulta repetida não duplica', async () => {
    const loja = await novaLoja();
    const envio = await novoEnvio(loja);
    const dados = { envioId: envio.id, pedidoId: envio.pedidoId };
    expect(await entregaDe(loja, envio)).toEqual({
      datas: { postado_em: null, entregue_em: null },
      eventos: [],
    });
    mudar(envio.etiquetas[0]!, 'posted');
    await rastrear(loja, envio);
    const postado = await entregaDe(loja, envio);
    expect(postado).toEqual({
      datas: { postado_em: expect.any(Date) as Date, entregue_em: null },
      eventos: [{ tipo: EVENTO_ENVIO_POSTADO, dados }],
    });
    await rastrear(loja, envio);
    expect(await entregaDe(loja, envio)).toEqual(postado);

    mudar(envio.etiquetas[0]!, 'delivered');
    await rastrear(loja, envio);
    await rastrear(loja, envio);
    expect(await entregaDe(loja, envio)).toEqual({
      datas: { ...postado.datas, entregue_em: expect.any(Date) as Date },
      eventos: [
        { tipo: EVENTO_ENVIO_POSTADO, dados },
        { tipo: EVENTO_ENVIO_ENTREGUE, dados },
      ],
    });
  });

  it('volta a postado depois de não entregue: mantém a data e o evento da primeira vez', async () => {
    const loja = await novaLoja();
    const envio = await novoEnvio(loja, { volumes: 2 });
    const [um, dois] = envio.etiquetas;
    mudar(um!, 'posted');
    mudar(dois!, 'posted');
    expect(await rastrear(loja, envio)).toBe('postado');
    const primeira = await entregaDe(loja, envio);
    mudar(um!, 'undelivered');
    expect(await rastrear(loja, envio)).toBe('nao_entregue');
    mudar(um!, 'delivered');
    expect(await rastrear(loja, envio)).toBe('postado');
    expect(await entregaDe(loja, envio)).toEqual(primeira);
    // O outro volume também não foi entregue: o aviso é um por envio.
    mudar(dois!, 'undelivered');
    expect(await rastrear(loja, envio)).toBe('nao_entregue');
    expect(await quantos(loja, envio, EVENTO_ENVIO_NAO_ENTREGUE)).toBe(1);
  });

  it('gerado direto para entregue grava só o entregue; não entregue grava só o seu, uma vez', async () => {
    const loja = await novaLoja();
    const [direto, recusado] = [await novoEnvio(loja), await novoEnvio(loja)];
    mudar(direto.etiquetas[0]!, 'delivered');
    expect(await rastrear(loja, direto)).toBe('entregue');
    const { datas, eventos } = await entregaDe(loja, direto);
    expect(datas).toEqual({ postado_em: null, entregue_em: expect.any(Date) as Date });
    expect(eventos.map((e) => e.tipo)).toEqual([EVENTO_ENVIO_ENTREGUE]);

    mudar(recusado.etiquetas[0]!, 'undelivered');
    expect(await rastrear(loja, recusado)).toBe('nao_entregue');
    expect(await entregaDe(loja, recusado)).toEqual({
      datas: { postado_em: null, entregue_em: null },
      eventos: [],
    });
    expect(await rastrear(loja, recusado)).toBe('nao_entregue');
    expect(await quantos(loja, recusado, EVENTO_ENVIO_NAO_ENTREGUE)).toBe(1);
    expect(await quantos(loja, direto, EVENTO_ENVIO_NAO_ENTREGUE)).toBe(0);
  });
});

describe('rastreio: volumes, cancelamento por fora e falhas', () => {
  it('dois volumes: um postado já deixa o envio postado; entregue só com os dois', async () => {
    const loja = await novaLoja();
    const envio = await novoEnvio(loja, { volumes: 2 });
    const [um, dois] = envio.etiquetas;
    mudar(um!, 'posted');
    expect(await rastrear(loja, envio)).toBe('postado');
    expect(await estados(loja, envio)).toEqual(['postado', 'postada', 'gerada']);
    // O volume que falta postar ainda se imprime, sozinho.
    const impressao = await painel(
      'POST',
      `/painel/pedidos/${envio.pedidoId}/envio/impressao`,
      loja,
    );
    expect(impressao.statusCode, impressao.body).toBe(200);
    expect(provedor.chamadasDe('print').at(-1)!.corpo.orders).toEqual([dois]);
    mudar(um!, 'delivered');
    mudar(dois!, 'undelivered');
    expect(await rastrear(loja, envio)).toBe('nao_entregue');
    mudar(dois!, 'delivered');
    expect(await rastrear(loja, envio)).toBe('entregue');
    expect((await doComprador(loja, envio))!.envio!.rastreios).toHaveLength(2);
  });

  it('cancelada por fora: total libera o pedido; parcial falha com etiqueta_cancelada; com outra postada, segue', async () => {
    const loja = await novaLoja();
    const total = await novoEnvio(loja);
    mudar(total.etiquetas[0]!, 'canceled');
    await avisar(total.etiquetas[0]!, 'cancelled');
    expect(await tratarUltimo(loja)).toBe('cancelado');
    expect((await detalhe(loja, total)).podeGerirEnvio).toBe(true);

    const parcial = await novoEnvio(loja, { volumes: 2 });
    mudar(parcial.etiquetas[0]!, 'canceled');
    expect(await rastrear(loja, parcial)).toBe('falhou');
    expect((await detalhe(loja, parcial)).envio).toMatchObject({
      erroCodigo: 'etiqueta_cancelada',
    });
    expect(await estados(loja, parcial)).toEqual(['falhou', 'cancelada', 'gerada']);
    expect(await rastrear(loja, parcial)).toBe('falhou');
    expect(await quantos(loja, parcial, EVENTO_ENVIO_FALHOU)).toBe(1);
    // Cancelada por inteiro não é falha.
    expect(await quantos(loja, total, EVENTO_ENVIO_FALHOU)).toBe(0);

    const postado = await novoEnvio(loja, { volumes: 2 });
    mudar(postado.etiquetas[0]!, 'canceled');
    mudar(postado.etiquetas[1]!, 'posted');
    expect(await rastrear(loja, postado)).toBe('postado');
    // O volume que não foi continua avisado, mesmo depois da entrega.
    mudar(postado.etiquetas[1]!, 'delivered');
    expect(await rastrear(loja, postado)).toBe('entregue');
    expect((await detalhe(loja, postado)).envio!.erroCodigo).toBe('etiqueta_cancelada');
  });

  it('etiqueta cancelada por fora avisa mesmo se aquela compra já tinha falhado', async () => {
    const loja = await novaLoja();
    const envio = await novoEnvio(loja, { volumes: 2 });
    const falhar = (depois: () => void) =>
      noJob(loja, () =>
        app.get(BancoLoja).transacao(async (tx) => {
          const dados = { tenantId: loja.id, envioId: envio.id, pedidoId: envio.pedidoId };
          await registrarFatoEnvio(tx, { ...dados, estado: 'falhou' });
          await registrarFatoEnvio(tx, { ...dados, estado: 'nao_entregue' });
          depois();
        }),
      );
    // A transação que volta não deixa evento.
    await expect(
      falhar(() => {
        throw new Error('conexão caiu');
      }),
    ).rejects.toThrow('conexão caiu');
    expect(await quantos(loja, envio, EVENTO_ENVIO_FALHOU)).toBe(0);
    expect(await quantos(loja, envio, EVENTO_ENVIO_NAO_ENTREGUE)).toBe(0);
    await falhar(() => undefined);
    expect(await quantos(loja, envio, EVENTO_ENVIO_FALHOU)).toBe(1);

    mudar(envio.etiquetas[0]!, 'canceled');
    expect(await rastrear(loja, envio)).toBe('falhou');
    expect(await quantos(loja, envio, EVENTO_ENVIO_FALHOU)).toBe(2);
  });

  it('compra ou cancelamento em andamento: o rastreio não toca', async () => {
    const loja = await novaLoja();
    const envio = await novoEnvio(loja, { estado: 'solicitado' });
    mudar(envio.etiquetas[0]!, 'posted');
    expect(await rastrear(loja, envio)).toBe('ignorado');
    expect(provedor.chamadasDe('orders')).toHaveLength(0);
    expect(await estados(loja, envio)).toEqual(['solicitado', 'gerada']);
  });

  it('integração desativada continua rastreando', async () => {
    const loja = await novaLoja();
    const envio = await novoEnvio(loja);
    await consultar(loja, 'update integracoes_loja set ativa = false');
    mudar(envio.etiquetas[0]!, 'posted');
    expect(await rastrear(loja, envio)).toBe('postado');
  });

  it('429 e 5xx são repetíveis e marcam a consulta; 404 e credencial recusada não mudam o estado', async () => {
    const loja = await novaLoja();
    const envio = await novoEnvio(loja, { volumes: 2 });
    const marcada = async () =>
      (
        await consultar<{ marcada: boolean }>(
          loja,
          'select rastreado_em is not null as marcada from envios where id = $1',
          [envio.id],
        )
      )[0]!.marcada;
    provedor.limitar.add('orders');
    await expect(rastrear(loja, envio)).rejects.toMatchObject({ repetivel: true });
    provedor.limitar.clear();
    provedor.perder.add('orders');
    await expect(rastrear(loja, envio)).rejects.toMatchObject({ repetivel: true });
    // Marcada mesmo assim: não segura a vez dos outros envios na varredura.
    expect(await marcada()).toBe(true);

    // Uma etiqueta sumiu no provedor: a outra ainda é lida.
    provedor.etiquetas.delete(envio.etiquetas[0]!);
    mudar(envio.etiquetas[1]!, 'posted');
    expect(await rastrear(loja, envio)).toBe('postado');
    expect(await estados(loja, envio)).toEqual(['postado', 'gerada', 'postada']);

    // Credencial recusada (401) ou removida: nada muda, nada estoura.
    const chamadas = provedor.chamadasDe('orders').length;
    provedor.revogarAcessos();
    expect(await rastrear(loja, envio)).toBe('postado');
    // Recusada na primeira etiqueta, nem tenta a segunda.
    expect(provedor.chamadasDe('orders')).toHaveLength(chamadas + 1);
    await consultar(
      loja,
      `update integracoes_loja set credenciais_cifradas = null, credencial_expira_em = null,
         ativa = false`,
    );
    expect(await rastrear(loja, envio)).toBe('postado');
    expect(provedor.chamadasDe('orders')).toHaveLength(chamadas + 1);
  });
});

describe('varredura do rastreio e filtro a enviar', () => {
  it('só envios em trânsito sem consulta há 24 h e pedidos há menos de 60 dias; a segunda rodada não repete', async () => {
    const loja = await novaLoja();
    const [velho, recente, antigo, consultado, final] = [
      await novoEnvio(loja),
      await novoEnvio(loja),
      await novoEnvio(loja),
      await novoEnvio(loja),
      await novoEnvio(loja, { estado: 'entregue' }),
    ];
    const datar = (envio: Envio, solicitado: string, consulta: string | null) =>
      consultar(
        loja,
        `update envios set solicitado_em = now() - $2::interval,
           rastreado_em = now() - $3::interval where id = $1`,
        [envio.id, solicitado, consulta],
      );
    await datar(velho, '2 days', null);
    await datar(recente, '23 hours', null);
    await datar(antigo, '61 days', null);
    await datar(consultado, '3 days', '1 hour');
    await datar(final, '3 days', null);

    const jobs: { name: string; data: { tenantId: string }; opts: { jobId: string } }[] = [];
    const tarefas = new TarefasRenovacao(
      app.get<Configuracao>(CONFIGURACAO, { strict: false }),
      { addBulk: (novos: typeof jobs) => Promise.resolve(jobs.push(...novos)) } as never,
      contexto,
      app.get(VarredorPedidos, { strict: false }),
      {} as never,
      app.get(EnviosService, { strict: false }),
      rastreio,
    );
    const daLoja = () => jobs.filter((j) => j.data.tenantId === loja.id);
    await tarefas.varrerRastreio(new Date('2026-12-21T06:00:00Z'));
    expect(daLoja()).toEqual([
      expect.objectContaining({
        name: TAREFA_RASTREAR_ENVIO,
        data: { tenantId: loja.id, envioId: velho.id },
      }),
    ]);
    expect(daLoja()[0]!.opts.jobId).toBe(`rastrear_envio_${velho.id}_2026-12-21`);

    mudar(velho.etiquetas[0]!, 'posted');
    expect(await tarefas.executar({ ...daLoja()[0]!, id: 'x' })).toBe('postado');
    jobs.length = 0;
    await tarefas.varrerRastreio();
    expect(daLoja()).toEqual([]);
  });

  it('aEnviar: pago, sem estorno nem contestação e sem envio postado; o resumo traz o estado do envio', async () => {
    const loja = await novaLoja();
    const semEnvio = await novoPedido(loja);
    const naoPago = await novoPedido(loja, 'aguardando_pagamento');
    const gerado = await novoEnvio(loja);
    const postado = await novoEnvio(loja, { estado: 'postado' });
    const cancelado = await novoEnvio(loja, { estado: 'cancelado' });
    const estornado = await novoPedido(loja);
    await consultar(
      loja,
      `insert into pagamentos (tenant_id, pedido_id, provedor, metodo, valor_centavos, status,
         chave_idempotencia, estornado_fora_em)
       values ($1, $2, 'falso', 'pix', 100, 'estornado', gen_random_uuid(), now())`,
      [loja.id, estornado],
    );
    const listar = async (filtro: string) => {
      const resposta = await painel('GET', `/painel/pedidos?aEnviar=${filtro}`, loja);
      expect(resposta.statusCode, resposta.body).toBe(200);
      const { itens } = listaPedidosPainelRespostaSchema.parse(resposta.json());
      return Object.fromEntries(itens.map((p) => [p.id, p.envioEstado]));
    };
    expect(await listar('true')).toEqual({
      [semEnvio]: null,
      [gerado.pedidoId]: 'gerado',
      [cancelado.pedidoId]: 'cancelado',
    });
    expect(await listar('false')).toEqual({
      [naoPago]: null,
      [postado.pedidoId]: 'postado',
      [estornado]: null,
    });
  });
});
