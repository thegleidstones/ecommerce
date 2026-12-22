import { randomUUID } from 'node:crypto';
import type { INestApplicationContext } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import {
  type AcaoEventosResposta,
  acaoEventosRespostaSchema,
  type EventoProblema,
  listaEventosProblemaRespostaSchema,
} from '@ecommerce/contratos';
import { type Queue, UnrecoverableError } from 'bullmq';
import type { Redis } from 'ioredis';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { carregarConfiguracao } from '../../src/config/configuracao.js';
import { gravarEventoOutbox } from '../../src/infra/banco/outbox.js';
import { SEMENTE } from '../../src/infra/banco/semente/dados.js';
import { executarTransacao } from '../../src/infra/banco/transacao.js';
import {
  CONSUMIDORES_EVENTOS,
  type ConsumidorEvento,
} from '../../src/infra/eventos/consumidores.js';
import { type DadosJobEvento, FILA_EVENTOS } from '../../src/infra/filas/filas.js';
import { WorkerModule } from '../../src/worker.module.js';
import { comoEquipe, comoLojista, criarApp, ORIGEM_MASTER } from '../apoio/app.js';
import { naLoja } from '../apoio/banco.js';

// Problemas do outbox no Master (etapa 7, fatia 4; decisão 0011).
const { administrador, suporte, financeiro, somenteLeitura } = SEMENTE.equipe;
const { aurora } = SEMENTE.lojas;
const TIPO = 'teste.evento';
/** O que nunca pode sair na resposta: vai nos dados do evento e nas mensagens de erro. */
const SEGREDO = 'maria@exemplo.com';

/** Consumidor controlado: cada teste diz o que ele faz. */
const tratar = vi.fn<(evento: DadosJobEvento) => Promise<void>>();
const consumidor: ConsumidorEvento = { nome: 'teste', tipos: [TIPO], tratar };
const falhar = () => Promise.reject(new UnrecoverableError('provedor_pagamento:sem_integracao'));

let app: NestFastifyApplication;
let worker: INestApplicationContext;
let fila: Queue;
let plataforma: pg.Pool;
let poolApp: pg.Pool;

const URL = '/master/eventos-problema';

const listar = (consulta = '', quem: string = administrador.id) =>
  app.inject({ method: 'GET', url: `${URL}${consulta}`, headers: comoEquipe(quem) });

const chamar = (acao: 'reenviar' | 'descartar', ids: string[], quem: string = administrador.id) =>
  app.inject({
    method: 'POST',
    url: `${URL}/${acao}`,
    headers: comoEquipe(quem),
    payload: { ids },
  });

async function agir(
  acao: 'reenviar' | 'descartar',
  ids: string[],
  quem?: string,
): Promise<AcaoEventosResposta> {
  const resposta = await chamar(acao, ids, quem);
  expect(resposta.statusCode, resposta.body).toBe(200);
  expect(resposta.headers['cache-control']).toBe('no-store');
  return acaoEventosRespostaSchema.parse(resposta.json());
}

/** Ações ao mesmo tempo: a que perde a trava recebe 409; a que chega logo depois é ignorada. */
async function feitosOuConflito(acao: 'reenviar' | 'descartar', id: string): Promise<number> {
  const resposta = await chamar(acao, [id]);
  if (resposta.statusCode === 409) return 0;
  expect(resposta.statusCode, resposta.body).toBe(200);
  return acaoEventosRespostaSchema.parse(resposta.json()).feitos;
}

const resultado = (feitos: number, ignorados = 0, naoProcessados = 0) => ({
  feitos,
  ignorados,
  naoProcessados,
});

async function naLista(id: string): Promise<EventoProblema | undefined> {
  const resposta = await listar('?porPagina=50');
  expect(resposta.statusCode, resposta.body).toBe(200);
  return listaEventosProblemaRespostaSchema.parse(resposta.json()).itens.find((e) => e.id === id);
}

async function esperarEstado(id: string, estado: string): Promise<void> {
  await vi.waitFor(async () => expect(await fila.getJobState(id)).toBe(estado), {
    timeout: 10_000,
    interval: 50,
  });
}

/** Põe um evento na fila e espera a falha esgotar. */
async function eventoQueFalhou(
  dados: object = {},
  opcoes: object = {},
  id: string = randomUUID(),
): Promise<string> {
  await fila.add(
    TIPO,
    {
      tenantId: aurora.id,
      eventoId: id,
      tipo: TIPO,
      agregadoId: randomUUID(),
      dados: { email: SEGREDO },
      ...dados,
    },
    { jobId: id, ...opcoes },
  );
  await esperarEstado(id, 'failed');
  return id;
}

/**
 * Evento com linha em outbox_eventos. Vai direto à fila: o publicador pega os eventos pendentes de
 * todos os arquivos de teste, e test/eventos já cobre esse caminho.
 */
async function eventoDoOutbox(): Promise<string> {
  const chaveIdempotencia = `${TIPO}:${randomUUID()}`;
  await executarTransacao(poolApp, aurora.id, (tx) =>
    gravarEventoOutbox(tx, {
      tenantId: aurora.id,
      tipo: TIPO,
      agregadoId: randomUUID(),
      dados: {},
      chaveIdempotencia,
    }),
  );
  const [linha] = await noOutbox('chave_idempotencia', chaveIdempotencia);
  return eventoQueFalhou({}, {}, linha!.id);
}

const noOutbox = (coluna: 'id' | 'chave_idempotencia', valor: string) =>
  naLoja(
    plataforma,
    aurora.id,
    async (c) =>
      (
        await c.query<{ id: string; tipo: string }>(
          `select id, tipo from outbox_eventos where ${coluna} = $1`,
          [valor],
        )
      ).rows,
  );

const auditoria = async (alvo: string) =>
  (
    await naLoja(plataforma, null, (c) =>
      c.query<{ acao: string; ator_id: string; dados: unknown }>(
        'select acao, ator_id, dados from auditoria_plataforma where alvo = $1 order by criado_em',
        [alvo],
      ),
    )
  ).rows;

const chamadas = (id: string) => tratar.mock.calls.filter(([e]) => e.eventoId === id).length;

beforeAll(async () => {
  app = await criarApp();
  const banco = inject('bancoE2E');
  plataforma = new pg.Pool({ connectionString: banco.urlPlataforma, max: 2 });
  poolApp = new pg.Pool({ connectionString: banco.urlApp, max: 1 });
  const modulo = await Test.createTestingModule({
    imports: [
      WorkerModule.registrar(carregarConfiguracao({ ...process.env, LOG_LEVEL: 'silent' })),
    ],
  })
    .overrideProvider(CONSUMIDORES_EVENTOS)
    .useValue([consumidor])
    .compile();
  modulo.useLogger(false);
  worker = await modulo.init();
  fila = worker.get<symbol, Queue>(FILA_EVENTOS);
  await fila.waitUntilReady();
  await app.get<symbol, Queue>(FILA_EVENTOS, { strict: false }).waitUntilReady();
});

afterAll(async () => {
  await worker?.close();
  await app?.close();
  await Promise.all([plataforma?.end(), poolApp?.end()]);
});

beforeEach(() => {
  tratar.mockReset().mockImplementation(falhar);
});

describe('Master: eventos com problema', () => {
  it('aparece com loja e motivo; corrigido e reenviado, conclui e sai', async () => {
    const id = await eventoDoOutbox();

    const item = await naLista(id);
    expect(item).toMatchObject({
      tipo: TIPO,
      loja: { id: aurora.id, nome: aurora.nome },
      motivo: 'provedor_pagamento:sem_integracao',
      tentativas: 1,
      reenviavel: true,
    });
    // O prazo de 30 dias vai no próprio job.
    expect((await fila.getJob(id))?.opts.removeOnFail).toEqual({ age: 30 * 24 * 3600 });

    tratar.mockResolvedValue();
    expect(await agir('reenviar', [id])).toEqual(resultado(1));
    await esperarEstado(id, 'completed');
    expect(await naLista(id)).toBeUndefined();
    expect(await auditoria(`evento:${id}`)).toEqual([
      {
        acao: 'evento.reenviado',
        ator_id: administrador.id,
        dados: { tipo: TIPO, loja_id: aurora.id },
      },
    ]);
  });

  it('reenviar duas vezes: a segunda é ignorada e o evento roda uma vez só', async () => {
    const id = await eventoQueFalhou();
    tratar.mockClear().mockResolvedValue();
    const feitos = await Promise.all([
      feitosOuConflito('reenviar', id),
      feitosOuConflito('reenviar', id),
    ]);
    expect(feitos.toSorted()).toEqual([0, 1]);
    await esperarEstado(id, 'completed');
    expect(await agir('reenviar', [id])).toEqual(resultado(0, 1));
    expect(chamadas(id)).toBe(1);
    expect(await auditoria(`evento:${id}`)).toHaveLength(1);
  });

  it('o evento reenviado ganha as 8 tentativas de novo', async () => {
    tratar.mockImplementation(() => Promise.reject(new Error(SEGREDO)));
    const id = await eventoQueFalhou({}, { backoff: { type: 'fixed', delay: 1 } });
    expect(chamadas(id)).toBe(8);
    expect(await naLista(id)).toMatchObject({ tentativas: 8, motivo: 'erro:Error' });

    await agir('reenviar', [id]);
    await vi.waitFor(() => expect(chamadas(id)).toBe(16), { timeout: 10_000, interval: 50 });
    await esperarEstado(id, 'failed');
    expect(await naLista(id)).toMatchObject({ tentativas: 8 });
  });

  it('descartar não apaga o evento que já voltou à fila', async () => {
    const id = await eventoQueFalhou();
    tratar.mockResolvedValue();
    await fila.pause();
    try {
      expect(await agir('reenviar', [id])).toEqual(resultado(1));
      expect(await agir('descartar', [id])).toEqual(resultado(0, 1));
      expect(await fila.getJob(id)).toBeDefined();
    } finally {
      await fila.resume();
    }
    await esperarEstado(id, 'completed');
  });

  it('descartado: some da fila, com auditoria, e a linha do outbox não muda', async () => {
    const id = await eventoDoOutbox();
    expect(await agir('descartar', [id])).toEqual(resultado(1));
    expect(await fila.getJob(id)).toBeUndefined();
    expect(await naLista(id)).toBeUndefined();
    expect(await noOutbox('id', id)).toEqual([{ id, tipo: TIPO }]);
    expect(await auditoria(`evento:${id}`)).toMatchObject([{ acao: 'evento.descartado' }]);
  });

  it('reenviar e descartar ao mesmo tempo: só uma das ações vale', async () => {
    const ids = await Promise.all(Array.from({ length: 6 }, () => eventoQueFalhou()));
    tratar.mockResolvedValue();
    for (const id of ids) {
      const [reenvio, descarte] = await Promise.all([
        feitosOuConflito('reenviar', id),
        feitosOuConflito('descartar', id),
      ]);
      expect(reenvio + descarte).toBe(1);
      if (reenvio) await esperarEstado(id, 'completed');
      else expect(await fila.getJob(id)).toBeUndefined();
      expect(await auditoria(`evento:${id}`)).toHaveLength(1);
    }
  });

  it('malformado: sem loja, só dá para descartar', async () => {
    const id = await eventoQueFalhou({ tenantId: SEGREDO });
    expect(await naLista(id)).toMatchObject({
      tipo: TIPO,
      loja: null,
      motivo: 'evento_invalido',
      reenviavel: false,
    });
    expect(await agir('reenviar', [id])).toEqual(resultado(0, 1));
    expect(await agir('descartar', [id])).toEqual(resultado(1));
    expect(await auditoria(`evento:${id}`)).toMatchObject([
      { acao: 'evento.descartado', dados: { tipo: TIPO, loja_id: null } },
    ]);
  });

  it('id inexistente ou nome de outra chave da fila é ignorado; entrada inválida é 400', async () => {
    expect(await agir('descartar', [randomUUID(), 'meta', 'failed', 'events'])).toEqual(
      resultado(0, 4),
    );
    expect(await fila.getJobCounts('failed')).toBeDefined();
    const id = randomUUID();
    for (const ids of [[], [id, id], ['a:b']]) {
      expect((await chamar('reenviar', ids)).statusCode).toBe(400);
    }
  });

  it('a fila cai no meio: confirma o que já foi feito e devolve o resto', async () => {
    const ids = [await eventoQueFalhou(), await eventoQueFalhou(), await eventoQueFalhou()];
    const filaApi = app.get<symbol, Queue>(FILA_EVENTOS, { strict: false });
    const original = filaApi.getJobState.bind(filaApi);
    const espia = vi
      .spyOn(filaApi, 'getJobState')
      .mockImplementationOnce(original)
      .mockRejectedValueOnce(new Error('Connection is closed.'));
    try {
      expect(await agir('descartar', ids)).toEqual(resultado(1, 0, 2));
    } finally {
      espia.mockRestore();
    }
    expect(await auditoria(`evento:${ids[0]}`)).toHaveLength(1);
    expect(await auditoria(`evento:${ids[1]}`)).toHaveLength(0);
    expect(await agir('descartar', ids)).toEqual(resultado(2, 1));
  });

  it('com outra ação em andamento, responde 409 na hora, sem agir', async () => {
    const id = await eventoQueFalhou();
    await naLoja(plataforma, null, async (c) => {
      await c.query(`select pg_advisory_xact_lock(hashtextextended('master:eventos-problema', 0))`);
      expect((await chamar('descartar', [id])).statusCode).toBe(409);
    });
    expect(await fila.getJobState(id)).toBe('failed');
    expect(await agir('descartar', [id])).toEqual(resultado(1));
  });

  it('a conexão da API não repete comandos pendentes quando volta', () => {
    const { connection } = app.get<symbol, Queue>(FILA_EVENTOS, { strict: false }).opts;
    expect((connection as Redis).options.autoResendUnfulfilledCommands).toBe(false);
  });

  it('pagina da falha mais recente para a mais antiga e audita a consulta', async () => {
    const primeiro = await eventoQueFalhou();
    const segundo = await eventoQueFalhou();
    const pagina = async (n: number) =>
      listaEventosProblemaRespostaSchema.parse((await listar(`?porPagina=1&pagina=${n}`)).json());
    const um = await pagina(1);
    expect(um.itens.map((e) => e.id)).toEqual([segundo]);
    expect((await pagina(2)).itens.map((e) => e.id)).toEqual([primeiro]);
    expect((await pagina(um.total + 1)).itens).toEqual([]);

    const { rows } = await naLoja(plataforma, null, (c) =>
      c.query<{ dados: unknown }>(
        `select dados from auditoria_plataforma where acao = 'eventos.listados' order by criado_em desc limit 1`,
      ),
    );
    expect(rows[0]!.dados).toEqual({ total: um.total, pagina: um.total + 1 });
  });

  it('a resposta nunca traz os dados do evento, a pilha ou a mensagem crua', async () => {
    tratar.mockImplementation(() => Promise.reject(new UnrecoverableError(`falhou: ${SEGREDO}`)));
    const id = await eventoQueFalhou();
    const resposta = await listar('?porPagina=50');
    expect(resposta.headers['cache-control']).toBe('no-store');
    expect(resposta.body).not.toContain(SEGREDO);
    expect(resposta.body).not.toMatch(/stacktrace|failedReason|"dados"|agregadoId/);
    expect(await naLista(id)).toMatchObject({ motivo: 'desconhecido' });
  });

  it('suporte vê e reenvia, mas não descarta', async () => {
    const id = await eventoQueFalhou();
    expect((await listar('', suporte.id)).statusCode).toBe(200);
    expect((await chamar('descartar', [id], suporte.id)).statusCode).toBe(403);
    expect(await fila.getJobState(id)).toBe('failed');
    tratar.mockResolvedValue();
    expect(await agir('reenviar', [id], suporte.id)).toEqual(resultado(1));
    expect(await auditoria(`evento:${id}`)).toMatchObject([{ ator_id: suporte.id }]);
  });

  it('financeiro e somente leitura: 403 em tudo; lojista e visitante não entram', async () => {
    const id = await eventoQueFalhou();
    for (const { id: quem } of [financeiro, somenteLeitura]) {
      expect((await listar('', quem)).statusCode).toBe(403);
      expect((await chamar('reenviar', [id], quem)).statusCode).toBe(403);
      expect((await chamar('descartar', [id], quem)).statusCode).toBe(403);
    }
    const lojista = {
      ...comoLojista(SEMENTE.lojistas.donoAurora.id, aurora.id),
      origin: ORIGEM_MASTER,
    };
    for (const headers of [lojista, { origin: ORIGEM_MASTER }]) {
      expect((await app.inject({ method: 'GET', url: URL, headers })).statusCode).toBe(401);
      for (const acao of ['reenviar', 'descartar']) {
        const resposta = await app.inject({
          method: 'POST',
          url: `${URL}/${acao}`,
          headers,
          payload: { ids: [id] },
        });
        expect(resposta.statusCode).toBe(401);
      }
    }
    expect(await fila.getJobState(id)).toBe('failed');
  });
});
