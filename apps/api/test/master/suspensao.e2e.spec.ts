import { randomUUID } from 'node:crypto';
import type { INestApplicationContext } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import {
  listaAuditoriaRespostaSchema,
  type LojaResposta,
  lojaRespostaSchema,
  type MotivoSuspensao,
} from '@ecommerce/contratos';
import type { Redis } from 'ioredis';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { carregarConfiguracao } from '../../src/config/configuracao.js';
import { SEMENTE } from '../../src/infra/banco/semente/dados.js';
import { ContextoRequisicao } from '../../src/infra/contexto/contexto.js';
import {
  CONSUMIDORES_EVENTOS,
  type ConsumidorEvento,
} from '../../src/infra/eventos/consumidores.js';
import { executarJobDaLoja } from '../../src/infra/filas/job-da-loja.js';
import { REDIS } from '../../src/infra/redis/redis.module.js';
import { WorkerModule } from '../../src/worker.module.js';
import { comoEquipe, comoLojista, criarApp } from '../apoio/app.js';
import { codigoDoErro, naLoja } from '../apoio/banco.js';
import { comoVitrine, hostDaLoja } from '../apoio/vitrine.js';

// Suspender e reativar pelo Master (etapa 7, fatia 2; decisão 0011).
type Linha = Record<string, unknown>;
const { administrador, suporte, financeiro, somenteLeitura } = SEMENTE.equipe;
const MOTIVO: MotivoSuspensao = 'suspeita_fraude';

let app: NestFastifyApplication;
let worker: INestApplicationContext;
let plataforma: pg.Pool;
let redis: Redis;

type Acao = 'ativar' | 'suspender' | 'reativar';

function chamar(
  id: string,
  acao: Acao,
  { quem = administrador.id, corpo = {} }: { quem?: string; corpo?: object } = {},
) {
  return app.inject({
    method: 'POST',
    url: `/master/lojas/${id}/${acao}`,
    headers: comoEquipe(quem),
    ...(acao === 'suspender' ? { payload: { motivo: MOTIVO, ...corpo } } : {}),
  });
}

async function mudar(id: string, acao: Acao): Promise<LojaResposta> {
  const resposta = await chamar(id, acao);
  expect(resposta.statusCode, `${acao}: ${resposta.body}`).toBe(200);
  expect(resposta.headers['cache-control']).toBe('no-store');
  return lojaRespostaSchema.parse(resposta.json());
}

interface Loja {
  id: string;
  subdominio: string;
  dono: string;
}

async function criarLoja(ativa = true): Promise<Loja> {
  const subdominio = `susp-${randomUUID().slice(0, 8)}`;
  const { rows } = await plataforma.query<{ id: string }>(
    `insert into tenants (nome, subdominio, documento, status, ativada_em)
     values ('Loja da Suspensão', $1, '52998224725', $2, case when $2 = 'ativa' then now() end)
     returning id`,
    [subdominio, ativa ? 'ativa' : 'pendente'],
  );
  const { id } = rows[0]!;
  const dono = randomUUID();
  await naLoja(plataforma, id, async (c) => {
    await c.query('insert into usuarios_lojista (id, nome, email) values ($1, $2, $3)', [
      dono,
      'Dona',
      `${dono}@teste.local`,
    ]);
    await c.query(
      `insert into membros_loja (tenant_id, usuario_id, papel) values ($1, $2, 'dono')`,
      [id, dono],
    );
  });
  return { id, subdominio, dono };
}

const vitrine = async ({ subdominio }: Loja) =>
  (
    await app.inject({
      method: 'GET',
      url: '/vitrine/loja',
      headers: comoVitrine(hostDaLoja(subdominio), 'GET', '/vitrine/loja'),
    })
  ).statusCode;

const painel = (loja: Loja, url: string) =>
  app.inject({ method: 'GET', url, headers: comoLojista(loja.dono, loja.id) });

const daLoja = async (loja: Loja, sql: string) =>
  (await naLoja(plataforma, loja.id, (c) => c.query<Linha>(sql))).rows;

const eventos = (loja: Loja) =>
  daLoja(loja, 'select id, tipo, agregado_id, dados from outbox_eventos order by criado_em');

const chaves = (loja: Loja) =>
  [`host:sub:${loja.subdominio}`, `tenant:${loja.id}:vitrine`] as const;

beforeAll(async () => {
  app = await criarApp();
  redis = app.get<Redis>(REDIS, { strict: false });
  plataforma = new pg.Pool({ connectionString: inject('bancoE2E').urlPlataforma, max: 2 });
  const modulo = await Test.createTestingModule({
    imports: [
      WorkerModule.registrar(carregarConfiguracao({ ...process.env, LOG_LEVEL: 'silent' })),
    ],
  }).compile();
  modulo.useLogger(false);
  worker = await modulo.init();
});

afterAll(async () => {
  await worker?.close();
  await app?.close();
  await plataforma?.end();
});

describe('Master: suspender e reativar', () => {
  it('suspende com o motivo e reativa, preservando a data da ativação', async () => {
    const loja = await criarLoja();
    const suspensa = await mudar(loja.id, 'suspender');
    expect(suspensa).toMatchObject({ status: 'suspensa', suspensao: { motivo: MOTIVO } });
    expect(suspensa.ativadaEm).not.toBeNull();

    const reativada = await mudar(loja.id, 'reativar');
    expect(reativada).toMatchObject({
      status: 'ativa',
      suspensao: null,
      ativadaEm: suspensa.ativadaEm,
    });

    const { rows } = await naLoja(plataforma, null, (c) =>
      c.query<Linha>(
        `select acao, ator_id, dados from auditoria_plataforma
          where alvo = $1 and acao in ('loja.suspensa', 'loja.reativada') order by criado_em`,
        [`loja:${loja.id}`],
      ),
    );
    const [suspensao, reativacao] = await eventos(loja);
    expect(rows).toEqual([
      {
        acao: 'loja.suspensa',
        ator_id: administrador.id,
        dados: {
          status_anterior: 'ativa',
          status_novo: 'suspensa',
          evento_id: suspensao!.id,
          motivo: MOTIVO,
        },
      },
      {
        acao: 'loja.reativada',
        ator_id: administrador.id,
        dados: { status_anterior: 'suspensa', status_novo: 'ativa', evento_id: reativacao!.id },
      },
    ]);
  });

  it('é idempotente, mesmo em paralelo: um evento por mudança e o motivo não troca', async () => {
    const loja = await criarLoja();
    const emParalelo = (acao: Acao) =>
      Promise.all(Array.from({ length: 5 }, () => mudar(loja.id, acao)));
    for (const { status } of await emParalelo('suspender')) expect(status).toBe('suspensa');
    const repetida = await chamar(loja.id, 'suspender', { corpo: { motivo: 'outro' } });
    expect(lojaRespostaSchema.parse(repetida.json()).suspensao?.motivo).toBe(MOTIVO);
    for (const { status } of await emParalelo('reativar')) expect(status).toBe('ativa');
    // Uma segunda suspensão é outro fato: gera os próprios eventos.
    await mudar(loja.id, 'suspender');
    expect((await eventos(loja)).map((e) => e.tipo)).toEqual([
      'loja.suspensa',
      'loja.reativada',
      'loja.suspensa',
    ]);
  });

  it('409 na pendente, nas duas rotas, e no ativar de uma suspensa', async () => {
    const pendente = await criarLoja(false);
    expect((await chamar(pendente.id, 'suspender')).statusCode).toBe(409);
    expect((await chamar(pendente.id, 'reativar')).statusCode).toBe(409);
    expect(await eventos(pendente)).toEqual([]);

    const loja = await criarLoja();
    await mudar(loja.id, 'suspender');
    expect((await chamar(loja.id, 'ativar')).statusCode).toBe(409);
    expect(await vitrine(loja)).toBe(404);
  });

  it('400 sem motivo ou fora da lista; 404 da inexistente; 403 dos outros papéis', async () => {
    const loja = await criarLoja();
    for (const motivo of [undefined, 'porque sim']) {
      const resposta = await chamar(loja.id, 'suspender', { corpo: { motivo } });
      expect(resposta.statusCode).toBe(400);
    }
    for (const acao of ['suspender', 'reativar'] as const) {
      expect((await chamar(randomUUID(), acao)).statusCode).toBe(404);
      for (const { id: quem } of [suporte, financeiro, somenteLeitura]) {
        expect((await chamar(loja.id, acao, { quem })).statusCode).toBe(403);
      }
    }
    expect(await eventos(loja)).toEqual([]);
    expect(await vitrine(loja)).toBe(200);
  });

  it('o banco recusa a suspensa sem data ou motivo, e a ativa com eles', async () => {
    const loja = await criarLoja();
    for (const mudanca of [
      "status = 'suspensa'",
      "status = 'suspensa', suspensa_em = now()",
      "status = 'suspensa', motivo_suspensao = 'outro'",
      "suspensa_em = now(), motivo_suspensao = 'outro'",
      "status = 'suspensa', suspensa_em = now(), motivo_suspensao = 'texto livre'",
    ]) {
      const codigo = await codigoDoErro(
        plataforma.query(`update tenants set ${mudanca} where id = $1`, [loja.id]),
      );
      expect(codigo, mudanca).toBe('23514');
    }
  });
});

describe('suspensão: o lojista', () => {
  it('perde o painel e o recupera; o motivo não aparece em lugar nenhum', async () => {
    const loja = await criarLoja();
    await mudar(loja.id, 'suspender');
    const fechado = await painel(loja, '/painel/loja');
    expect(fechado.statusCode).toBe(403);
    await mudar(loja.id, 'reativar');

    const respostas = await Promise.all(
      ['/painel/loja', '/painel/auditoria', '/painel/auth/sessao'].map((url) => painel(loja, url)),
    );
    expect(respostas.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    const { itens } = listaAuditoriaRespostaSchema.parse(respostas[1]!.json());
    expect(itens.map((i) => i.acao)).toEqual(
      expect.arrayContaining(['loja.suspensa', 'loja.reativada']),
    );
    const visto = JSON.stringify([
      fechado.body,
      respostas.map((r) => r.body),
      await eventos(loja),
      await daLoja(loja, 'select * from auditoria_loja'),
    ]);
    expect(visto).not.toMatch(/motivo|fraude/i);
  });
});

describe('suspensão: vitrine e cache', () => {
  it('fecha e abre na hora, mesmo com a loja em cache, sem mexer na outra', async () => {
    const [loja, outra] = [await criarLoja(), await criarLoja()];
    for (const l of [loja, outra]) {
      expect(await vitrine(l)).toBe(200);
      await redis.hset(chaves(l)[1], '/vitrine/loja', 'x');
    }
    await mudar(loja.id, 'suspender');
    expect(await redis.exists(...chaves(loja))).toBe(0);
    expect(await vitrine(loja)).toBe(404);
    expect(await redis.exists(...chaves(outra))).toBe(2);
    expect(await vitrine(outra)).toBe(200);
    expect((await painel(outra, '/painel/loja')).statusCode).toBe(200);

    await mudar(loja.id, 'reativar');
    expect(await vitrine(loja)).toBe(200);
    await redis.del(chaves(outra)[1]);
  });

  it('o worker apaga a entrada "ativa" regravada por uma leitura simultânea, só da loja dele', async () => {
    const [loja, outra] = [await criarLoja(), await criarLoja()];
    await mudar(loja.id, 'suspender');
    for (const l of [loja, outra]) {
      await redis.set(chaves(l)[0], JSON.stringify({ t: l.id, s: 'ativa' }), 'EX', 300);
      await redis.hset(chaves(l)[1], '/vitrine/loja', 'x');
    }
    expect(await vitrine(loja)).toBe(200);

    const [evento] = await eventos(loja);
    const consumidor = worker
      .get<ConsumidorEvento[]>(CONSUMIDORES_EVENTOS, { strict: false })
      .find((c) => c.nome === 'invalidacao-loja')!;
    expect(consumidor.tipos).toEqual(['loja.suspensa', 'loja.reativada']);
    await executarJobDaLoja(
      worker.get(ContextoRequisicao, { strict: false }),
      { tenantId: loja.id },
      null,
      // Os dados do evento não escolhem a loja: só o contexto do job.
      () =>
        consumidor.tratar({
          tenantId: outra.id,
          eventoId: String(evento!.id),
          tipo: 'loja.suspensa',
          agregadoId: outra.id,
          dados: { tenantId: outra.id },
        }),
    );
    expect(await vitrine(loja)).toBe(404);
    expect(await redis.exists(...chaves(outra))).toBe(2);
    await redis.del(...chaves(outra));
  });
});
