import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { lojaPainelRespostaSchema } from '@ecommerce/contratos';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { SEMENTE } from '../../src/infra/banco/semente/dados.js';
import { executarTransacao } from '../../src/infra/banco/transacao.js';
import { membrosLoja } from '../../src/infra/banco/schema/index.js';
import { comoLojista, criarApp } from '../apoio/app.js';

// Item 2 da seção 5: conexões compartilhadas. Muitas transações e requisições paralelas alternando
// as lojas, num pool pequeno, sem nunca surgir dado cruzado nem a loja sobrar na conexão.
const A = SEMENTE.lojas.aurora.id;
const B = SEMENTE.lojas.brisa.id;

let pool: pg.Pool;
let app: NestFastifyApplication;

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: inject('bancoE2E').urlApp, max: 3 });
  app = await criarApp();
});

afterAll(async () => {
  await app?.close();
  await pool.end();
});

describe('isolamento: conexões compartilhadas', () => {
  it('300 transações paralelas alternando A e B num pool de 3 conexões nunca cruzam dados', async () => {
    const tarefas = Array.from({ length: 300 }, (_, i) => {
      const loja = i % 2 === 0 ? A : B;
      return executarTransacao(pool, loja, async (tx) => {
        const linhas = await tx
          .selectDistinct({ tenantId: membrosLoja.tenantId })
          .from(membrosLoja);
        return { loja, vistas: linhas.map((l) => l.tenantId) };
      });
    });
    for (const { loja, vistas } of await Promise.all(tarefas)) {
      expect(vistas).toEqual([loja]);
    }
  });

  it('a loja não sobrevive ao fim da transação nem a erros', async () => {
    await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        executarTransacao(pool, i % 2 === 0 ? A : B, () =>
          i % 3 === 0 ? Promise.reject(new Error('falha proposital')) : Promise.resolve(),
        ).catch(() => undefined),
      ),
    );
    const restos = await Promise.all(
      Array.from({ length: 6 }, () =>
        pool.query<{ loja: string | null }>(
          "select current_setting('app.tenant_id', true) as loja",
        ),
      ),
    );
    for (const { rows } of restos) expect(rows[0]!.loja ?? '').toBe('');
  });

  it('set_config local fora de transação não persiste para o próximo comando', async () => {
    const cliente = await pool.connect();
    try {
      await cliente.query("select set_config('app.tenant_id', $1, true)", [A]);
      const { rows } = await cliente.query<{ loja: string | null }>(
        "select current_setting('app.tenant_id', true) as loja",
      );
      expect(rows[0]!.loja ?? '').toBe('');
      expect((await cliente.query('select * from membros_loja')).rowCount).toBe(0);
    } finally {
      cliente.release();
    }
  });

  it('100 requisições paralelas de lojistas de A e B recebem cada um a própria loja', async () => {
    const donoA = SEMENTE.lojistas.donoAurora.id;
    const donoB = SEMENTE.lojistas.donoBrisa.id;
    const respostas = await Promise.all(
      Array.from({ length: 100 }, async (_, i) => {
        const [usuario, loja] = i % 2 === 0 ? [donoA, A] : [donoB, B];
        const resposta = await app.inject({
          method: 'GET',
          url: '/painel/loja',
          headers: comoLojista(usuario, loja),
        });
        return { loja, status: resposta.statusCode, corpo: resposta.json<unknown>() };
      }),
    );
    for (const { loja, status, corpo } of respostas) {
      expect(status).toBe(200);
      expect(lojaPainelRespostaSchema.parse(corpo).id).toBe(loja);
    }
  });
});
