import { randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import { Logger } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  autorizacaoFreteRespostaSchema,
  checkoutConflitoSchema,
  freteLojaRespostaSchema,
  integracaoConflitoSchema,
  integracaoFreteRespostaSchema,
  listaIntegracoesRespostaSchema,
} from '@ecommerce/contratos';
import type { Redis } from 'ioredis';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  carregarConfiguracao,
  CONFIGURACAO,
  type Configuracao,
} from '../../src/config/configuracao.js';
import { COFRE_SEGREDOS, type CofreSegredos } from '../../src/infra/auth/cofre-segredos.js';
import { BancoLoja } from '../../src/infra/banco/banco-loja.service.js';
import { VarredorPedidos } from '../../src/infra/banco/varredor-pedidos.service.js';
import { ContextoRequisicao } from '../../src/infra/contexto/contexto.js';
import { TAREFA_RENOVAR_INTEGRACAO } from '../../src/infra/filas/filas.js';
import { executarJobDaLoja } from '../../src/infra/filas/job-da-loja.js';
import { chaveRedisDaLoja } from '../../src/infra/redis/chaves.js';
import { REDIS } from '../../src/infra/redis/redis.module.js';
import { FabricasFrete } from '../../src/modules/frete/fabricas-frete.js';
import { FabricaFreteMelhorEnvio } from '../../src/modules/frete/melhor-envio/fabrica-frete-melhor-envio.js';
import {
  EVENTO_INTEGRACAO_REAUTORIZAR,
  RenovacaoFreteService,
} from '../../src/modules/frete/renovacao-frete.service.js';
import { EnviosService } from '../../src/modules/frete/envios.service.js';
import { RastreioEnviosService } from '../../src/modules/frete/rastreio-envios.service.js';
import { TarefasRenovacao } from '../../src/modules/frete/tarefas-renovacao.js';
import { AusenciaIntegracao } from '../../src/modules/integracoes/ausencia-integracao.js';
import { decifrarCredenciais } from '../../src/modules/integracoes/credenciais.js';
import { IntegracoesLeitura } from '../../src/modules/integracoes/integracoes.leitura.js';
import { EVENTO_TESTE_SOLICITADO } from '../../src/modules/integracoes/integracoes.service.js';
import { TesteConexaoConsumidor } from '../../src/modules/integracoes/teste-conexao.consumidor.js';
import { FabricasPagamento } from '../../src/modules/pagamentos/fabricas-pagamento.js';
import { comoLojista, criarApp } from '../apoio/app.js';
import { naLoja } from '../apoio/banco.js';
import { APLICATIVO_FALSO, MelhorEnvioFalso } from '../apoio/melhor-envio-falso.js';
import { comoVitrine, hostDaLoja } from '../apoio/vitrine.js';

// Base do frete (etapa 5, fatia 8a; decisão 0009) contra o servidor falso do Melhor Envio.
const BASE = '/painel/integracoes';
const FALSO = `${BASE}/frete/falso`;
const ME = `${BASE}/frete/melhor_envio`;
const DIA = 24 * 60 * 60_000;

const DADOS_ENVIO = {
  remetente: {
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
  },
  contingencia: { valorCentavos: 2500, prazoDias: 10 },
  postagemDias: 1,
};

interface LojaTeste {
  id: string;
  subdominio: string;
  dono: string;
  /** Também dono da loja. */
  socio: string;
  gerente: string;
}

let provedor: MelhorEnvioFalso;
let app: NestFastifyApplication;
let poolApp: pg.Pool;
let poolPlataforma: pg.Pool;
let redis: Redis;
let contexto: ContextoRequisicao;
let testeConexao: TesteConexaoConsumidor;
/** Tudo o que a aplicação registrou no log, antes do redact. */
let registrado = '';

async function novaLoja(): Promise<LojaTeste> {
  const subdominio = `frete-${randomUUID().slice(0, 8)}`;
  const { rows } = await poolPlataforma.query<{ id: string }>(
    `insert into tenants (nome, subdominio, documento, status)
     values ('Loja Frete', $1, '11222333000181', 'ativa') returning id`,
    [subdominio],
  );
  const id = rows[0]!.id;
  const [dono, socio, gerente] = [randomUUID(), randomUUID(), randomUUID()];
  for (const [usuario, papel] of [
    [dono, 'dono'],
    [socio, 'dono'],
    [gerente, 'gerente'],
  ]) {
    await poolPlataforma.query(
      'insert into usuarios_lojista (id, nome, email) values ($1, $2, $3)',
      [usuario, papel, `${usuario}@teste.local`],
    );
    await naLoja(poolPlataforma, id, (c) =>
      c.query('insert into membros_loja (tenant_id, usuario_id, papel) values ($1, $2, $3)', [
        id,
        usuario,
        papel,
      ]),
    );
  }
  return { id, subdominio, dono, socio, gerente };
}

function pedir(
  metodo: 'GET' | 'PUT' | 'POST',
  url: string,
  loja: LojaTeste,
  opcoes: { como?: string; payload?: unknown } = {},
) {
  return app.inject({
    method: metodo,
    url,
    headers: comoLojista(opcoes.como ?? loja.dono, loja.id),
    ...(opcoes.payload !== undefined && { payload: opcoes.payload as Record<string, unknown> }),
  });
}

const consultar = <T extends pg.QueryResultRow>(
  loja: string,
  sql: string,
  valores: unknown[] = [],
) => naLoja(poolApp, loja, async (c) => (await c.query<T>(sql, valores)).rows);

interface LinhaIntegracao {
  id: string;
  ativa: boolean;
  status_conexao: string;
  erro_codigo: string | null;
  credenciais_cifradas: string;
  credencial_expira_em: Date;
}

async function linhaDe(loja: LojaTeste): Promise<LinhaIntegracao> {
  const [linha] = await consultar<LinhaIntegracao>(
    loja.id,
    "select * from integracoes_loja where provedor = 'melhor_envio'",
  );
  return linha!;
}

function credenciaisDe(loja: LojaTeste, linha: LinhaIntegracao): Record<string, unknown> {
  return decifrarCredenciais(
    app.get<CofreSegredos>(COFRE_SEGREDOS, { strict: false }),
    { tenantId: loja.id, categoria: 'frete', provedor: 'melhor_envio' },
    linha.credenciais_cifradas,
  );
}

async function autorizar(loja: LojaTeste): Promise<string> {
  const resposta = await pedir('POST', `${ME}/autorizar`, loja, {
    payload: { ambiente: 'sandbox' },
  });
  expect(resposta.statusCode, resposta.body).toBe(200);
  const url = new URL(autorizacaoFreteRespostaSchema.parse(resposta.json()).url);
  return url.searchParams.get('state')!;
}

const concluir = (loja: LojaTeste, corpo: { code: string; state: string }, como?: string) =>
  pedir('POST', `${ME}/concluir`, loja, { como, payload: corpo });

/** Autoriza e conclui; devolve a linha gravada. */
async function conectar(loja: LojaTeste): Promise<LinhaIntegracao> {
  const state = await autorizar(loja);
  const resposta = await concluir(loja, { code: provedor.autorizar(), state });
  expect(resposta.statusCode, resposta.body).toBe(200);
  return linhaDe(loja);
}

/** Pede o teste e roda o job do worker; devolve o desfecho. */
async function testar(loja: LojaTeste) {
  expect((await pedir('POST', `${ME}/testar`, loja)).statusCode).toBe(202);
  const [evento] = await consultar<{
    id: string;
    agregado_id: string;
    dados: Record<string, unknown>;
  }>(
    loja.id,
    `select id, agregado_id, dados from outbox_eventos where tipo = $1
     order by criado_em desc, id desc limit 1`,
    [EVENTO_TESTE_SOLICITADO],
  );
  const job = {
    tenantId: loja.id,
    eventoId: evento!.id,
    tipo: EVENTO_TESTE_SOLICITADO,
    agregadoId: evento!.agregado_id,
    dados: evento!.dados,
  };
  return executarJobDaLoja(contexto, job, null, () => testeConexao.testar(job));
}

/** Uma réplica do worker. */
const replica = (banco = app.get(BancoLoja)) =>
  new RenovacaoFreteService(
    redis,
    app.get<CofreSegredos>(COFRE_SEGREDOS, { strict: false }),
    banco,
    contexto,
    app.get(FabricaFreteMelhorEnvio, { strict: false }),
  );

const renovar = (loja: LojaTeste, integracaoId: string) =>
  executarJobDaLoja(contexto, { tenantId: loja.id }, null, () => replica().renovar(integracaoId));

/** Eventos do aviso ao lojista (etapa 6, fatia 4b). */
const recusas = (loja: LojaTeste) =>
  consultar(loja.id, 'select agregado_id, dados from outbox_eventos where tipo = $1', [
    EVENTO_INTEGRACAO_REAUTORIZAR,
  ]);

const vencerEm = (loja: LojaTeste, dias: number) =>
  consultar(
    loja.id,
    `update integracoes_loja set credencial_expira_em = now() + make_interval(days => $1)
     where provedor = 'melhor_envio'`,
    [dias],
  );

async function novaVariacao(loja: LojaTeste): Promise<string> {
  const medidas = { pesoG: 450, alturaMm: 40, larguraMm: 280, comprimentoMm: 350 };
  const produto = await pedir('POST', '/painel/produtos', loja, {
    payload: {
      nome: `Frete ${randomUUID().slice(0, 8)}`,
      status: 'ativo',
      variacoes: [{ ...medidas, custoCentavos: 1000, precoCentavos: 5000, estoqueInicial: 5 }],
    },
  });
  expect(produto.statusCode, produto.body).toBe(201);
  return produto.json<{ variacoes: { id: string }[] }>().variacoes[0]!.id;
}

let momento = Date.now();

function vitrine(loja: LojaTeste, caminho: string, corpo: unknown, token: string) {
  const texto = JSON.stringify(corpo);
  momento = Math.max(Date.now(), momento + 1);
  return app.inject({
    method: 'POST',
    url: caminho,
    headers: {
      ...comoVitrine(hostDaLoja(loja.subdominio), 'POST', caminho, {
        corpo: texto,
        carrinho: token,
        momento,
      }),
      'content-type': 'application/json',
    },
    payload: texto,
  });
}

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
  });
  app = await criarApp({ ajustar: (c) => c.overrideProvider(CONFIGURACAO).useValue(config) });
  // criarApp desliga o log do Nest: aqui ele é capturado inteiro.
  const anotar = (...partes: unknown[]) => {
    registrado += inspect(partes, { depth: 6 });
  };
  Logger.overrideLogger({ log: anotar, warn: anotar, error: anotar, debug: anotar });
  const banco = inject('bancoE2E');
  poolApp = new pg.Pool({ connectionString: banco.urlApp, max: 3 });
  poolPlataforma = new pg.Pool({ connectionString: banco.urlPlataforma, max: 2 });
  redis = app.get<Redis>(REDIS, { strict: false });
  contexto = app.get(ContextoRequisicao);
  testeConexao = new TesteConexaoConsumidor(
    app.get(BancoLoja),
    contexto,
    app.get(IntegracoesLeitura, { strict: false }),
    app.get(FabricasPagamento, { strict: false }),
    app.get(FabricasFrete, { strict: false }),
    app.get(AusenciaIntegracao, { strict: false }),
  );
});

afterEach(() => provedor.limpar());

afterAll(async () => {
  await app?.close();
  await poolApp?.end();
  await poolPlataforma?.end();
  await provedor?.fechar();
});

describe('Melhor Envio: autorização (OAuth)', () => {
  it('autorizar devolve a página do provedor; o state vai ao Redis só como resumo, com validade', async () => {
    const loja = await novaLoja();
    const resposta = await pedir('POST', `${ME}/autorizar`, loja, {
      payload: { ambiente: 'sandbox' },
    });
    expect(resposta.headers['cache-control']).toBe('no-store');
    const url = new URL(autorizacaoFreteRespostaSchema.parse(resposta.json()).url);
    expect(`${url.origin}${url.pathname}`).toBe(`${provedor.url}/oauth/authorize`);
    expect(url.searchParams.get('redirect_uri')).toBe(
      'http://painel.teste/integracoes/melhor-envio/retorno',
    );
    expect(url.search).not.toContain(APLICATIVO_FALSO.clientSecret);
    const state = url.searchParams.get('state')!;
    expect(state).toHaveLength(43);

    const chaves = await redis.keys(`*${loja.id}*frete-oauth*`);
    expect(chaves).toHaveLength(1);
    expect(chaves[0]).not.toContain(state);
    expect(await redis.get(chaves[0]!)).not.toContain(state);
    const validade = await redis.ttl(chaves[0]!);
    expect(validade).toBeGreaterThan(500);
    expect(validade).toBeLessThanOrEqual(600);
  });

  it('concluir guarda os tokens cifrados, com vencimento, e pede novo teste; o teste usa o token', async () => {
    const loja = await novaLoja();
    const linha = await conectar(loja);
    expect(linha).toMatchObject({ ativa: false, status_conexao: 'nao_testada', erro_codigo: null });
    expect(linha.credencial_expira_em.getTime()).toBeGreaterThan(Date.now() + 29 * DIA);
    expect(credenciaisDe(loja, linha)).toEqual({
      accessToken: provedor.emitidos.at(-2),
      refreshToken: provedor.emitidos.at(-1),
    });
    const [chamada] = provedor.chamadasDeToken();
    expect(chamada!.agente).toContain('contato@plataforma.exemplo');
    expect(chamada!.corpo).toMatchObject({
      grant_type: 'authorization_code',
      redirect_uri: 'http://painel.teste/integracoes/melhor-envio/retorno',
    });

    expect(await testar(loja)).toBe('ok');
    const lista = listaIntegracoesRespostaSchema.parse((await pedir('GET', BASE, loja)).json());
    expect(lista.provedoresFrete).toEqual(['falso', 'melhor_envio']);
    expect(lista.integracoes).toMatchObject([
      { categoria: 'frete', provedor: 'melhor_envio', configurada: true, statusConexao: 'ok' },
    ]);
  });

  it('ativar: primeiro o teste, depois o remetente; com os dois, ativa (fatia 8c)', async () => {
    const loja = await novaLoja();
    const motivo = async () => {
      const resposta = await pedir('POST', `${ME}/ativar`, loja);
      expect(resposta.statusCode).toBe(409);
      return integracaoConflitoSchema.parse(resposta.json()).motivo;
    };
    await conectar(loja);
    expect(await motivo()).toBe('conexao_nao_testada');
    await testar(loja);
    expect(await motivo()).toBe('remetente_incompleto');
    expect((await pedir('PUT', '/painel/frete', loja, { payload: DADOS_ENVIO })).statusCode).toBe(
      200,
    );
    const ativada = await pedir('POST', `${ME}/ativar`, loja);
    expect(ativada.statusCode, ativada.body).toBe(200);
    expect((await linhaDe(loja)).ativa).toBe(true);
  });

  it('state de outra loja, de outro usuário, repetido ou vencido: 400, sem chamar o provedor', async () => {
    const [a, b] = [await novaLoja(), await novaLoja()];
    const code = provedor.autorizar();
    const recusada = async (resposta: ReturnType<typeof concluir>) => {
      const { statusCode, body } = await resposta;
      expect(statusCode, body).toBe(400);
      expect(body).toContain('autorizacao_invalida');
      expect(body).not.toContain(code);
    };

    const daA = await autorizar(a);
    await recusada(concluir(b, { code, state: daA }));
    // Outro dono da mesma loja: recusa e gasta o state.
    await recusada(concluir(a, { code, state: daA }, a.socio));
    await recusada(concluir(a, { code, state: daA }));

    const vencido = await autorizar(a);
    for (const chave of await redis.keys(`*${a.id}*frete-oauth*`)) await redis.del(chave);
    await recusada(concluir(a, { code, state: vencido }));
    expect(provedor.chamadasDeToken()).toHaveLength(0);

    // Uso único: depois de concluir, o mesmo state não vale.
    const state = await autorizar(a);
    expect((await concluir(a, { code, state })).statusCode).toBe(200);
    await recusada(concluir(a, { code: provedor.autorizar(), state }));
    expect(provedor.chamadasDeToken()).toHaveLength(1);
  });

  it('código recusado: 400; provedor fora do ar ou aplicativo recusado: 503; nada é gravado', async () => {
    const loja = await novaLoja();
    const recusado = await concluir(loja, { code: 'nao-existe', state: await autorizar(loja) });
    expect(recusado.statusCode).toBe(400);
    expect(recusado.body).toContain('autorizacao_invalida');
    for (const [status, corpo] of [
      [500, {}],
      [401, { error: 'invalid_client', message: 'detalhe-do-provedor' }],
    ] as const) {
      const state = await autorizar(loja);
      provedor.responderToken(status, corpo);
      const resposta = await concluir(loja, { code: provedor.autorizar(), state });
      expect(resposta.statusCode, resposta.body).toBe(503);
      expect(resposta.body).toContain('provedor_indisponivel');
      expect(resposta.body).not.toContain('detalhe-do-provedor');
    }
    expect(await linhaDe(loja)).toBeUndefined();
  });

  it('ambiente sem aplicativo: 400 ambiente_indisponivel; o PUT não conecta o Melhor Envio', async () => {
    const loja = await novaLoja();
    const producao = await pedir('POST', `${ME}/autorizar`, loja, {
      payload: { ambiente: 'producao' },
    });
    expect(producao.statusCode).toBe(400);
    expect(producao.body).toContain('ambiente_indisponivel');
    const direto = await pedir('PUT', ME, loja, {
      payload: { credenciais: { accessToken: 'x', refreshToken: 'y' } },
    });
    expect(direto.statusCode).toBe(400);
  });

  it('teto próprio por loja', async () => {
    const [a, b] = [await novaLoja(), await novaLoja()];
    for (let i = 0; i < 10; i += 1) await autorizar(a);
    const payload = { ambiente: 'sandbox' };
    expect((await pedir('POST', `${ME}/autorizar`, a, { payload })).statusCode).toBe(429);
    expect((await pedir('POST', `${ME}/autorizar`, b, { payload })).statusCode).toBe(200);
  });

  it('só o dono: o gerente recebe 403 em todas as rotas de frete', async () => {
    const loja = await novaLoja();
    for (const [metodo, url, payload] of [
      ['PUT', FALSO, {}],
      ['POST', `${ME}/autorizar`, { ambiente: 'sandbox' }],
      ['POST', `${ME}/concluir`, { code: 'x', state: 'y' }],
      ['POST', `${ME}/testar`, undefined],
      ['POST', `${ME}/ativar`, undefined],
      ['POST', `${ME}/desativar`, undefined],
      ['POST', `${ME}/desconectar`, undefined],
      ['GET', '/painel/frete', undefined],
      ['PUT', '/painel/frete', DADOS_ENVIO],
    ] as const) {
      const resposta = await pedir(metodo, url, loja, { como: loja.gerente, payload });
      expect(resposta.statusCode, `${metodo} ${url}`).toBe(403);
    }
  });
});

describe('Melhor Envio: desconectar', () => {
  it('apaga credencial e vencimento, sai da renovação, audita sem segredo e é idempotente', async () => {
    const loja = await novaLoja();
    const { id } = await conectar(loja);
    await testar(loja);
    await vencerEm(loja, 1);
    const varredor = app.get(VarredorPedidos, { strict: false });
    const alvo = { tenantId: loja.id, integracaoId: id };
    expect(await varredor.integracoesARenovar(1000)).toContainEqual(alvo);

    const resposta = await pedir('POST', `${ME}/desconectar`, loja);
    expect(resposta.statusCode, resposta.body).toBe(200);
    expect(resposta.headers['cache-control']).toBe('no-store');
    expect(integracaoFreteRespostaSchema.parse(resposta.json())).toMatchObject({
      configurada: false,
      ativa: false,
      statusConexao: 'nao_testada',
      erroCodigo: null,
      testadaEm: null,
      credencialDica: null,
    });
    const [linha] = await consultar<Record<string, unknown>>(
      loja.id,
      "select * from integracoes_loja where provedor = 'melhor_envio'",
    );
    expect(linha).toMatchObject({
      id,
      credenciais_cifradas: null,
      credencial_expira_em: null,
      credencial_dica: null,
      ativa: false,
    });
    expect(await varredor.integracoesARenovar(1000)).not.toContainEqual(alvo);
    expect(await renovar(loja, id)).toBe('dispensada');

    // Repetir não muda nada nem audita de novo.
    const repetida = await pedir('POST', `${ME}/desconectar`, loja);
    expect(repetida.statusCode).toBe(200);
    expect(repetida.json()).toEqual(resposta.json());
    const auditoria = await consultar<{ dados: unknown }>(
      loja.id,
      "select dados from auditoria_loja where acao = 'integracao.desconectada'",
    );
    expect(auditoria.map((a) => a.dados)).toEqual([
      { categoria: 'frete', provedor: 'melhor_envio' },
    ]);

    // Sem credencial não há o que testar; conectar de novo volta ao normal.
    expect((await pedir('POST', `${ME}/testar`, loja)).statusCode).toBe(404);
    const lista = listaIntegracoesRespostaSchema.parse((await pedir('GET', BASE, loja)).json());
    expect(lista.integracoes).toMatchObject([{ provedor: 'melhor_envio', configurada: false }]);
    expect((await conectar(loja)).id).toBe(id);
    expect(await testar(loja)).toBe('ok');
  });

  it('sem integração: 404; na loja A não muda a B', async () => {
    const [a, b] = [await novaLoja(), await novaLoja()];
    expect((await pedir('POST', `${ME}/desconectar`, a)).statusCode).toBe(404);
    await conectar(a);
    await conectar(b);
    const antes = await linhaDe(b);
    expect((await pedir('POST', `${ME}/desconectar`, a)).statusCode).toBe(200);
    expect(await linhaDe(b)).toEqual(antes);
    // O dono da B não age na A.
    expect((await pedir('POST', `${ME}/desconectar`, a, { como: b.dono })).statusCode).toBe(403);
  });

  it('desconectar durante a renovação: o resultado dela é descartado, sem token gravado', async () => {
    const loja = await novaLoja();
    const { id } = await conectar(loja);
    await vencerEm(loja, 1);
    provedor.antesDoToken = async () => {
      provedor.antesDoToken = null;
      expect((await pedir('POST', `${ME}/desconectar`, loja)).statusCode).toBe(200);
    };
    expect(await renovar(loja, id)).toBe('substituida');
    expect(await linhaDe(loja)).toMatchObject({
      credenciais_cifradas: null,
      credencial_expira_em: null,
    });
  });
});

describe('Melhor Envio: renovação dos tokens', () => {
  it('troca os tokens e o vencimento, sem desativar nem mexer no teste', async () => {
    const loja = await novaLoja();
    const antes = await conectar(loja);
    await testar(loja);
    const { refreshToken } = credenciaisDe(loja, antes);
    expect(await renovar(loja, antes.id)).toBe('dispensada');

    await vencerEm(loja, 9);
    expect(await renovar(loja, antes.id)).toBe('renovada');
    const depois = await linhaDe(loja);
    expect(depois.status_conexao).toBe('ok');
    expect(depois.credencial_expira_em.getTime()).toBeGreaterThan(Date.now() + 29 * DIA);
    expect(credenciaisDe(loja, depois).refreshToken).toBe(provedor.emitidos.at(-1));
    expect(provedor.chamadasDeToken().at(-1)!.corpo).toMatchObject({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    });
    expect(await testar(loja)).toBe('ok');
    // A trava é solta.
    expect(await redis.exists(chaveRedisDaLoja(loja.id, 'frete-renovacao-trava'))).toBe(0);
  });

  it('duas réplicas ao mesmo tempo chamam o provedor uma vez', async () => {
    const loja = await novaLoja();
    const { id } = await conectar(loja);
    await vencerEm(loja, 1);
    provedor.limpar();
    provedor.antesDoToken = () => new Promise((pronto) => setTimeout(pronto, 200));
    const desfechos = await Promise.all([renovar(loja, id), renovar(loja, id)]);
    expect(desfechos.sort()).toEqual(['em_andamento', 'renovada']);
    expect(await renovar(loja, id)).toBe('dispensada');
    expect(provedor.chamadasDeToken()).toHaveLength(1);
  });

  it('refresh token recusado: falhou com reautorizar, visível no painel e fora da varredura até autorizar de novo', async () => {
    const loja = await novaLoja();
    const { id } = await conectar(loja);
    await vencerEm(loja, 1);
    provedor.responderToken(400, { error: 'invalid_grant' });
    expect(await renovar(loja, id)).toBe('reautorizar');
    const [resposta] = listaIntegracoesRespostaSchema.parse(
      (await pedir('GET', BASE, loja)).json(),
    ).integracoes;
    expect(resposta).toMatchObject({ statusConexao: 'falhou', erroCodigo: 'reautorizar' });
    // Testar não esconde o aviso, mesmo com o token de acesso ainda válido.
    const teste = await pedir('POST', `${ME}/testar`, loja);
    expect(teste.statusCode).toBe(409);
    expect(integracaoConflitoSchema.parse(teste.json()).motivo).toBe('reautorizar');
    expect(await renovar(loja, id)).toBe('dispensada');
    const varredor = app.get(VarredorPedidos, { strict: false });
    const alvo = { tenantId: loja.id, integracaoId: id };
    expect(await varredor.integracoesARenovar(1000)).not.toContainEqual(alvo);
    const recusa = { agregado_id: id, dados: { integracaoId: id } };
    expect(await recusas(loja)).toEqual([recusa]);

    expect((await conectar(loja)).erro_codigo).toBeNull();
    await vencerEm(loja, 1);
    expect(await varredor.integracoesARenovar(1000)).toContainEqual(alvo);
    // Recusada outra vez depois de reconectar: outro aviso.
    provedor.responderToken(400, { error: 'invalid_grant' });
    expect(await renovar(loja, id)).toBe('reautorizar');
    expect(await recusas(loja)).toEqual([recusa, recusa]);
  });

  it('aplicativo recusado, limite ou queda: o erro sobe para a fila repetir e a loja não é marcada', async () => {
    const loja = await novaLoja();
    const { id } = await conectar(loja);
    await vencerEm(loja, 1);
    const antes = await linhaDe(loja);
    for (const [status, corpo, codigo] of [
      [401, { error: 'invalid_client' }, 'aplicativo_recusado'],
      [400, { error: 'invalid_request' }, 'aplicativo_recusado'],
      [429, {}, 'limite_provedor'],
      [503, {}, 'provedor_indisponivel'],
    ] as const) {
      provedor.responderToken(status, corpo);
      await expect(renovar(loja, id)).rejects.toMatchObject({ codigo, repetivel: true });
    }
    expect(await linhaDe(loja)).toEqual(antes);
    // O refresh token continua valendo na nova tentativa.
    expect(await renovar(loja, id)).toBe('renovada');
  });

  it('refresh token vencido (15 dias depois do acesso): reautorizar, sem chamar o provedor', async () => {
    const loja = await novaLoja();
    const { id } = await conectar(loja);
    provedor.limpar();
    await vencerEm(loja, -16);
    expect(await renovar(loja, id)).toBe('reautorizar');
    expect((await linhaDe(loja)).erro_codigo).toBe('reautorizar');
    expect(provedor.chamadasDeToken()).toHaveLength(0);
  });

  it('banco falha ao gravar: tenta de novo, sem perder os tokens nem repetir a chamada', async () => {
    const loja = await novaLoja();
    const { id } = await conectar(loja);
    await vencerEm(loja, 1);
    provedor.limpar();
    const real = app.get(BancoLoja);
    let chamadas = 0;
    const instavel = {
      transacao: (fn: Parameters<BancoLoja['transacao']>[0]) => {
        chamadas += 1;
        // 1ª: leitura. 2ª: gravação que falha.
        return chamadas === 2 ? Promise.reject(new Error('conexão caiu')) : real.transacao(fn);
      },
    } as unknown as BancoLoja;
    const servico = replica(instavel);
    expect(
      await executarJobDaLoja(contexto, { tenantId: loja.id }, null, () => servico.renovar(id)),
    ).toBe('renovada');
    expect(chamadas).toBe(3);
    expect(provedor.chamadasDeToken()).toHaveLength(1);
    expect(credenciaisDe(loja, await linhaDe(loja)).refreshToken).toBe(provedor.emitidos.at(-1));
  });

  it('gravação da recusa cai antes do commit: a nova tentativa grava um evento só', async () => {
    const loja = await novaLoja();
    const { id } = await conectar(loja);
    await vencerEm(loja, 1);
    provedor.responderToken(400, { error: 'invalid_grant' });
    const real = app.get(BancoLoja);
    let chamadas = 0;
    const instavel = {
      transacao: (fn: Parameters<BancoLoja['transacao']>[0]) =>
        real.transacao(async (tx) => {
          const resultado = await fn(tx);
          if (++chamadas === 2) throw new Error('conexão caiu');
          return resultado;
        }),
    } as unknown as BancoLoja;
    const servico = replica(instavel);
    expect(
      await executarJobDaLoja(contexto, { tenantId: loja.id }, null, () => servico.renovar(id)),
    ).toBe('reautorizar');
    expect(chamadas).toBe(3);
    expect(await recusas(loja)).toHaveLength(1);
  });

  it('autorização nova no meio: o resultado da renovação é descartado', async () => {
    const loja = await novaLoja();
    const { id } = await conectar(loja);
    for (const recusa of [false, true]) {
      await vencerEm(loja, 1);
      let nova: LinhaIntegracao | undefined;
      provedor.antesDoToken = async () => {
        provedor.antesDoToken = null;
        nova = await conectar(loja);
        if (recusa) provedor.responderToken(400, { error: 'invalid_grant' });
      };
      expect(await renovar(loja, id)).toBe('substituida');
      expect(await linhaDe(loja)).toEqual(nova);
      expect(await recusas(loja)).toEqual([]);
    }
  });

  it('teste de conexão no meio não perde o token novo', async () => {
    const loja = await novaLoja();
    const { id } = await conectar(loja);
    await vencerEm(loja, 1);
    provedor.antesDoToken = async () => {
      provedor.antesDoToken = null;
      expect(await testar(loja)).toBe('ok');
    };
    expect(await renovar(loja, id)).toBe('renovada');
    const linha = await linhaDe(loja);
    expect(credenciaisDe(loja, linha).refreshToken).toBe(provedor.emitidos.at(-1));
    expect(linha.status_conexao).toBe('ok');
  });

  it('a varredura enfileira um job por integração, com id do dia, e o job renova na loja certa', async () => {
    const loja = await novaLoja();
    const { id } = await conectar(loja);
    await vencerEm(loja, 5);
    const jobs: { name: string; data: unknown; opts: { jobId: string } }[] = [];
    const tarefas = new TarefasRenovacao(
      app.get<Configuracao>(CONFIGURACAO, { strict: false }),
      { addBulk: (novos: typeof jobs) => Promise.resolve(jobs.push(...novos)) } as never,
      contexto,
      app.get(VarredorPedidos, { strict: false }),
      replica(),
      app.get(EnviosService, { strict: false }),
      app.get(RastreioEnviosService, { strict: false }),
    );
    await tarefas.varrer(new Date('2026-12-21T06:00:00Z'));
    const job = jobs.find((j) => j.opts.jobId === `renovar_${loja.id}_${id}_2026-12-21`)!;
    expect(job).toMatchObject({
      name: TAREFA_RENOVAR_INTEGRACAO,
      data: { tenantId: loja.id, integracaoId: id },
    });
    // O id desta integração com outra loja no contexto não acha nada.
    const outra = await novaLoja();
    const trocado = { ...job, id: 'x', data: { tenantId: outra.id, integracaoId: id } };
    expect(await tarefas.executar(trocado)).toBe('dispensada');
    expect(await tarefas.executar({ ...job, id: job.opts.jobId })).toBe('renovada');
  });
});

describe('Melhor Envio: segredos', () => {
  it('tokens, códigos e segredo do aplicativo nunca em resposta, evento, auditoria ou log', async () => {
    const loja = await novaLoja();
    const state = await autorizar(loja);
    const respostas = [(await concluir(loja, { code: provedor.autorizar(), state })).body];
    await testar(loja);
    const { id } = await linhaDe(loja);
    await vencerEm(loja, 1);
    await renovar(loja, id);
    await vencerEm(loja, 1);
    provedor.responderToken(400, { error: 'invalid_grant' });
    await renovar(loja, id);
    respostas.push((await pedir('GET', BASE, loja)).body);
    const registros = JSON.stringify([
      await consultar(loja.id, 'select * from outbox_eventos'),
      await consultar(loja.id, 'select * from auditoria_loja'),
    ]);
    expect(registros).toContain('integracao.renovada');
    expect(registros).toContain('integracao.renovacao_recusada');
    // Os avisos do cliente do provedor passaram pela captura.
    expect(registrado).toContain('ClienteMelhorEnvio');
    for (const segredo of [...provedor.emitidos, state, APLICATIVO_FALSO.clientSecret]) {
      for (const texto of [...respostas, registros, registrado]) {
        expect(texto.includes(segredo)).toBe(false);
      }
    }
  });
});

describe('frete: isolamento, dados de envio e checkout', () => {
  it('a integração e os dados de envio da A não aparecem na B', async () => {
    const [a, b] = [await novaLoja(), await novaLoja()];
    await conectar(a);
    expect((await pedir('PUT', '/painel/frete', a, { payload: DADOS_ENVIO })).statusCode).toBe(200);

    const lista = listaIntegracoesRespostaSchema.parse((await pedir('GET', BASE, b)).json());
    expect(lista.integracoes).toEqual([]);
    expect((await pedir('POST', `${ME}/testar`, b)).statusCode).toBe(404);
    const daB = await pedir('GET', '/painel/frete', b);
    expect(freteLojaRespostaSchema.parse(daB.json())).toEqual({
      remetente: null,
      contingencia: null,
      postagemDias: 0,
    });
    // O dono da B não é membro da A.
    for (const url of [BASE, '/painel/frete']) {
      expect((await pedir('GET', url, a, { como: b.dono })).statusCode).toBe(403);
    }
  });

  it('dados de envio: grava, lê e valida; a auditoria leva só os nomes dos campos', async () => {
    const loja = await novaLoja();
    const gravada = await pedir('PUT', '/painel/frete', loja, { payload: DADOS_ENVIO });
    expect(gravada.statusCode, gravada.body).toBe(200);
    expect(gravada.headers['cache-control']).toBe('no-store');
    const lida = await pedir('GET', '/painel/frete', loja);
    expect(lida.json()).toEqual(gravada.json());
    expect(freteLojaRespostaSchema.parse(lida.json())).toMatchObject(DADOS_ENVIO);

    // Repetir não grava; mudar o endereço e tirar a contingência, sim.
    await pedir('PUT', '/painel/frete', loja, { payload: DADOS_ENVIO });
    const { remetente } = DADOS_ENVIO;
    const mudou = await pedir('PUT', '/painel/frete', loja, {
      payload: {
        remetente: { ...remetente, endereco: { ...remetente.endereco, numero: '2000' } },
        contingencia: null,
        postagemDias: 1,
      },
    });
    expect(freteLojaRespostaSchema.parse(mudou.json())).toMatchObject({
      remetente: { endereco: { numero: '2000' } },
      contingencia: null,
    });
    const auditoria = await consultar<{ dados: unknown }>(
      loja.id,
      "select dados from auditoria_loja where acao = 'frete.dados_alterados' order by criado_em, id",
    );
    expect(auditoria.map((a) => a.dados)).toEqual([
      {
        campos: [
          'nome',
          'documento',
          'telefone',
          'email',
          'endereco',
          'contingencia',
          'postagem_dias',
        ],
      },
      { campos: ['endereco', 'contingencia'] },
    ]);

    for (const payload of [
      { ...DADOS_ENVIO, contingencia: { valorCentavos: 100 } },
      { ...DADOS_ENVIO, contingencia: { valorCentavos: -1, prazoDias: 1 } },
      { ...DADOS_ENVIO, remetente: { ...remetente, documento: '123' } },
      { ...DADOS_ENVIO, extra: 1 },
      { ...DADOS_ENVIO, postagemDias: 31 },
    ]) {
      const resposta = await pedir('PUT', '/painel/frete', loja, { payload });
      expect(resposta.statusCode, JSON.stringify(payload)).toBe(400);
    }
  });

  // O falso não exige remetente: esta loja não tem dados de envio.
  it('o falso conecta e ativa pela API; sem frete ativo a cotação responde 409 frete_indisponivel', async () => {
    const loja = await novaLoja();
    const variacaoId = await novaVariacao(loja);
    const token = `${randomUUID()}${randomUUID()}`.replaceAll('-', '').slice(0, 43);
    const item = await vitrine(
      loja,
      '/vitrine/carrinho/itens',
      { variacaoId, quantidade: 1 },
      token,
    );
    expect(item.statusCode, item.body).toBe(200);
    const cotar = () => vitrine(loja, '/vitrine/frete/cotacao', { cep: '01310100' }, token);

    const sem = await cotar();
    expect(sem.statusCode, sem.body).toBe(409);
    expect(checkoutConflitoSchema.parse(sem.json()).motivo).toBe('frete_indisponivel');

    const conectada = await pedir('PUT', FALSO, loja, { payload: {} });
    expect(conectada.statusCode, conectada.body).toBe(200);
    expect(integracaoFreteRespostaSchema.parse(conectada.json())).toMatchObject({
      statusConexao: 'nao_testada',
    });
    expect((await pedir('POST', `${FALSO}/ativar`, loja)).statusCode).toBe(409);
    await consultar(
      loja.id,
      "update integracoes_loja set status_conexao = 'ok', testada_em = now()",
    );
    expect((await pedir('POST', `${FALSO}/ativar`, loja)).statusCode).toBe(200);
    expect((await cotar()).statusCode).toBe(200);
    expect((await pedir('POST', `${FALSO}/desativar`, loja)).statusCode).toBe(200);
    expect((await cotar()).statusCode).toBe(409);
  });
});
