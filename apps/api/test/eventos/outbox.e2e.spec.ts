import { randomUUID } from 'node:crypto';
import type { INestApplicationContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { carregarConfiguracao } from '../../src/config/configuracao.js';
import { gravarEventoOutbox } from '../../src/infra/banco/outbox.js';
import {
  type FilaPublicacao,
  type OpcoesPublicador,
  PublicadorOutbox,
  TempoLimitePublicacaoError,
} from '../../src/infra/banco/publicador-outbox.js';
import { SEMENTE } from '../../src/infra/banco/semente/dados.js';
import { executarTransacao } from '../../src/infra/banco/transacao.js';
import { FILA_EVENTOS, FILA_EVENTOS_PROBLEMA } from '../../src/infra/filas/filas.js';
import { WorkerModule } from '../../src/worker.module.js';
import { naLoja } from '../apoio/banco.js';

// Publicador do outbox (decisão 0006): banco → fila `eventos` → consumidores, com o papel "sistema".
const A = SEMENTE.lojas.aurora.id;
const B = SEMENTE.lojas.brisa.id;

const banco = inject('bancoE2E');
let poolApp: pg.Pool;
let poolSistema1: pg.Pool;
let poolSistema2: pg.Pool;

/** Fila de mentira: guarda os ids enviados (ou falha, ou nunca responde). */
function filaFalsa(comportamento: 'aceita' | 'falha' | 'trava' = 'aceita') {
  const enviados: string[] = [];
  const fila: FilaPublicacao = {
    addBulk(jobs) {
      if (comportamento === 'falha') return Promise.reject(new Error('redis fora do ar'));
      if (comportamento === 'trava') return new Promise(() => undefined);
      for (const job of jobs) {
        expect(job.opts?.jobId).toBe(job.data.eventoId);
        expect(job.name).toBe(job.data.tipo);
        enviados.push(job.data.eventoId);
      }
      return Promise.resolve();
    },
  };
  return { fila, enviados };
}

const OPCOES: OpcoesPublicador = {
  // Lote grande: os eventos pendentes dos outros arquivos de teste entram junto.
  lote: 10_000,
  intervaloMs: 100,
  tempoLimiteMs: 300,
  ligado: false,
};

async function gravarEvento(tenantId: string, tipo = 'teste.evento'): Promise<string> {
  const chave = `${tipo}:${randomUUID()}`;
  await executarTransacao(poolApp, tenantId, (tx) =>
    gravarEventoOutbox(tx, {
      tenantId,
      tipo,
      agregadoId: randomUUID(),
      dados: {},
      chaveIdempotencia: chave,
    }),
  );
  const { rows } = await poolSistema1.query<{ id: string }>(
    'select id from outbox_eventos where tenant_id = $1 and chave_idempotencia = $2',
    [tenantId, chave],
  );
  return rows[0]!.id;
}

async function publicados(ids: string[]): Promise<Record<string, boolean>> {
  const { rows } = await poolSistema1.query<{ id: string; publicado: boolean }>(
    'select id, publicado_em is not null as publicado from outbox_eventos where id = any($1)',
    [ids],
  );
  return Object.fromEntries(rows.map((r) => [r.id, r.publicado]));
}

async function publicarTudo(publicador: PublicadorOutbox): Promise<void> {
  while ((await publicador.publicarLote()) > 0) {
    /* até não sobrar pendente */
  }
}

async function esperar(condicao: () => Promise<boolean>, ms = 10_000): Promise<void> {
  const limite = Date.now() + ms;
  while (!(await condicao())) {
    if (Date.now() > limite) throw new Error('condição não atingida a tempo');
    await new Promise((r) => setTimeout(r, 100));
  }
}

beforeAll(() => {
  poolApp = new pg.Pool({ connectionString: banco.urlApp, max: 2 });
  poolSistema1 = new pg.Pool({ connectionString: banco.urlSistema, max: 2 });
  poolSistema2 = new pg.Pool({ connectionString: banco.urlSistema, max: 2 });
});

afterAll(async () => {
  await Promise.all([poolApp?.end(), poolSistema1?.end(), poolSistema2?.end()]);
});

describe('publicador do outbox', () => {
  it('envia o evento com jobId = id e nome = tipo e marca publicado_em', async () => {
    const id = await gravarEvento(A);
    const { fila, enviados } = filaFalsa();
    await publicarTudo(new PublicadorOutbox(poolSistema1, fila, OPCOES));

    expect(enviados.filter((e) => e === id)).toHaveLength(1);
    expect(await publicados([id])).toEqual({ [id]: true });
  });

  it('publica eventos de todas as lojas (papel sistema)', async () => {
    const ids = [await gravarEvento(A), await gravarEvento(B)];
    const { fila, enviados } = filaFalsa();
    await publicarTudo(new PublicadorOutbox(poolSistema1, fila, OPCOES));
    expect(enviados).toEqual(expect.arrayContaining(ids));
  });

  it('Redis fora do ar: o lote volta a ficar pendente e sai quando ele volta', async () => {
    const id = await gravarEvento(A);

    const falha = filaFalsa('falha');
    await expect(
      new PublicadorOutbox(poolSistema1, falha.fila, OPCOES).publicarLote(),
    ).rejects.toThrow();
    expect(await publicados([id])).toEqual({ [id]: false });

    const trava = filaFalsa('trava');
    await expect(
      new PublicadorOutbox(poolSistema1, trava.fila, OPCOES).publicarLote(),
    ).rejects.toBeInstanceOf(TempoLimitePublicacaoError);
    expect(await publicados([id])).toEqual({ [id]: false });

    const volta = filaFalsa();
    await publicarTudo(new PublicadorOutbox(poolSistema1, volta.fila, OPCOES));
    expect(volta.enviados).toContain(id);
    expect(await publicados([id])).toEqual({ [id]: true });
  });

  it('2 publicadores em paralelo (SKIP LOCKED): cada evento sai uma única vez', async () => {
    const ids = await Promise.all(
      Array.from({ length: 40 }, (_, i) => gravarEvento(i % 2 === 0 ? A : B)),
    );
    const um = filaFalsa();
    const dois = filaFalsa();
    const opcoes = { ...OPCOES, lote: 3 };
    await Promise.all([
      publicarTudo(new PublicadorOutbox(poolSistema1, um.fila, opcoes)),
      publicarTudo(new PublicadorOutbox(poolSistema2, dois.fila, opcoes)),
    ]);

    const todos = [...um.enviados, ...dois.enviados].filter((e) => ids.includes(e));
    expect(todos.toSorted()).toEqual(ids.toSorted());
    expect(um.enviados.some((e) => ids.includes(e))).toBe(true);
    expect(dois.enviados.some((e) => ids.includes(e))).toBe(true);
    expect(Object.values(await publicados(ids)).every(Boolean)).toBe(true);
  });

  it('o papel app não consegue marcar evento como publicado', async () => {
    const id = await gravarEvento(A);
    await expect(
      naLoja(poolApp, A, (c) =>
        c.query('update outbox_eventos set publicado_em = now() where id = $1', [id]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });
});

describe('worker: fila eventos → consumidores', () => {
  let worker: INestApplicationContext;
  let redis: Redis;

  beforeAll(async () => {
    const configuracao = carregarConfiguracao({ ...process.env, LOG_LEVEL: 'silent' });
    const modulo = await Test.createTestingModule({
      imports: [WorkerModule.registrar(configuracao)],
    }).compile();
    modulo.useLogger(false);
    worker = await modulo.init();
    redis = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: 1 });
  });

  afterAll(async () => {
    await worker?.close();
    await redis?.quit();
  });

  it('produto.atualizado apaga o cache da vitrine da loja', async () => {
    const chave = `tenant:${A}:vitrine`;
    await redis.hset(chave, 'campo-teste', '{}');
    const id = await gravarEvento(A, 'produto.atualizado');

    // A conexão da fila não tem fila offline: espera ficar pronta antes de publicar.
    await worker.get<symbol, Queue>(FILA_EVENTOS).waitUntilReady();
    const publicador = worker.get(PublicadorOutbox);
    await publicarTudo(publicador);
    expect(await publicados([id])).toEqual({ [id]: true });

    await esperar(async () => (await redis.exists(chave)) === 0);
    const fila = worker.get<symbol, Queue>(FILA_EVENTOS);
    await esperar(async () => (await fila.getJob(id))?.finishedOn !== undefined);
    expect(await (await fila.getJob(id))?.isCompleted()).toBe(true);
  });

  it('job sem loja válida não toca em nada e vai para eventos-problema sem nova tentativa', async () => {
    const fila = worker.get<symbol, Queue>(FILA_EVENTOS);
    const problemas = worker.get<symbol, Queue>(FILA_EVENTOS_PROBLEMA);
    const id = randomUUID();
    await fila.add(
      'produto.atualizado',
      { tenantId: 'loja-b', eventoId: id, tipo: 'produto.atualizado', agregadoId: id, dados: {} },
      { jobId: id },
    );

    await esperar(async () => (await problemas.getJob(id)) !== undefined);
    const job = await fila.getJob(id);
    expect(await job?.isFailed()).toBe(true);
    expect(job?.attemptsMade).toBe(1);
  });
});
