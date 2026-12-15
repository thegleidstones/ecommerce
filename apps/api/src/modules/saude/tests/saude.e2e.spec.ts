import 'reflect-metadata';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { saudeProntoRespostaSchema, saudeVivoRespostaSchema } from '@ecommerce/contratos';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../../../app.module.js';
import { carregarConfiguracao } from '../../../config/configuracao.js';
import { POOL_PG } from '../../../infra/banco/banco.module.js';

// Requer Postgres e Redis reais: `docker compose up -d` em infra/ (ou os serviços do CI).
describe('saúde (e2e)', () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    const configuracao = carregarConfiguracao({ ...process.env, LOG_LEVEL: 'silent' });
    const modulo = await Test.createTestingModule({
      imports: [AppModule.registrar(configuracao)],
    }).compile();
    app = modulo.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('GET /saude/vivo responde 200 no formato do contrato', async () => {
    const resposta = await app.inject({ method: 'GET', url: '/saude/vivo' });
    expect(resposta.statusCode).toBe(200);
    expect(resposta.headers['cache-control']).toBe('no-store');
    expect(saudeVivoRespostaSchema.parse(resposta.json()).servico).toBe('api');
  });

  it('GET /saude/pronto responde 200 com Postgres e Redis no ar', async () => {
    const resposta = await app.inject({ method: 'GET', url: '/saude/pronto' });
    expect(resposta.statusCode).toBe(200);
    const corpo = saudeProntoRespostaSchema.parse(resposta.json());
    expect(corpo.dependencias.postgres.status).toBe('ok');
    expect(corpo.dependencias.redis.status).toBe('ok');
  });

  it('a API conecta com papel sem superusuário e sem BYPASSRLS', async () => {
    const pool = app.get<pg.Pool>(POOL_PG);
    const { rows } = await pool.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      'select rolsuper, rolbypassrls from pg_roles where rolname = current_user',
    );
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });
});
