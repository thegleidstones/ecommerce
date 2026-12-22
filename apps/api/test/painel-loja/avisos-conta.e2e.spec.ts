import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { PapelLojista } from '@ecommerce/contratos';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { comoLojista, criarApp } from '../apoio/app.js';
import { naLoja } from '../apoio/banco.js';

// Avisos que cada pessoa desliga, por loja (etapa 6, fatia 4c; decisão 0010). Lojas próprias: os
// outros arquivos rodam em paralelo no mesmo banco.
const CAMINHO = '/painel/conta/avisos';

let app: NestFastifyApplication;
let plataforma: pg.Pool;
let lojaA: string;
let lojaB: string;
/** Dono das duas lojas. */
let dono: string;
let gerente: string;

async function novaLoja(): Promise<string> {
  const { rows } = await plataforma.query<{ id: string }>(
    `insert into tenants (nome, subdominio, documento, status)
     values ('Loja Avisos', $1, '11222333000181', 'ativa') returning id`,
    [`avisos-conta-${randomUUID().slice(0, 8)}`],
  );
  return rows[0]!.id;
}

async function novaPessoa(papel: PapelLojista, ...lojas: string[]): Promise<string> {
  const id = randomUUID();
  await plataforma.query('insert into usuarios_lojista (id, nome, email) values ($1, $2, $3)', [
    id,
    papel,
    `${id}@teste.local`,
  ]);
  for (const loja of lojas) {
    await naLoja(plataforma, loja, (c) =>
      c.query('insert into membros_loja (tenant_id, usuario_id, papel) values ($1, $2, $3)', [
        loja,
        id,
        papel,
      ]),
    );
  }
  return id;
}

const ler = (pessoa: string, loja: string) =>
  app.inject({ method: 'GET', url: CAMINHO, headers: comoLojista(pessoa, loja) });

const salvar = (pessoa: string, loja: string, payload: object) =>
  app.inject({ method: 'PUT', url: CAMINHO, headers: comoLojista(pessoa, loja), payload });

beforeAll(async () => {
  app = await criarApp();
  plataforma = new pg.Pool({ connectionString: inject('bancoE2E').urlPlataforma, max: 2 });
});

afterAll(async () => {
  await app?.close();
  await plataforma?.end();
});

beforeEach(async () => {
  lojaA = await novaLoja();
  lojaB = await novaLoja();
  dono = await novaPessoa('dono', lojaA, lojaB);
  gerente = await novaPessoa('gerente', lojaA);
});

describe('avisos da conta', () => {
  it('vem ligado; desligar vale só para a pessoa e a loja, e dá para religar', async () => {
    const inicial = await ler(dono, lojaA);
    expect(inicial.json()).toEqual({ pedidoPago: true });
    expect(inicial.headers['cache-control']).toBe('no-store');

    const desligado = await salvar(dono, lojaA, { pedidoPago: false });
    expect(desligado.statusCode, desligado.body).toBe(200);
    expect(desligado.json()).toEqual({ pedidoPago: false });
    expect((await ler(dono, lojaA)).json()).toEqual({ pedidoPago: false });
    // A mesma pessoa na outra loja e a outra pessoa na mesma loja.
    expect((await ler(dono, lojaB)).json()).toEqual({ pedidoPago: true });
    expect((await ler(gerente, lojaA)).json()).toEqual({ pedidoPago: true });

    expect((await salvar(gerente, lojaA, { pedidoPago: false })).statusCode).toBe(200);
    expect((await salvar(dono, lojaA, { pedidoPago: true })).json()).toEqual({ pedidoPago: true });
    expect((await ler(gerente, lojaA)).json()).toEqual({ pedidoPago: false });
  });

  it('403 para operador, somente leitura e quem não é da loja, sem mudar nada', async () => {
    for (const papel of ['operador', 'somente_leitura'] as const) {
      const pessoa = await novaPessoa(papel, lojaA);
      expect((await ler(pessoa, lojaA)).statusCode, papel).toBe(403);
      expect((await salvar(pessoa, lojaA, { pedidoPago: false })).statusCode, papel).toBe(403);
    }
    expect((await ler(gerente, lojaB)).statusCode).toBe(403);
    expect((await salvar(gerente, lojaB, { pedidoPago: false })).statusCode).toBe(403);
    for (const loja of [lojaA, lojaB]) {
      const { rows } = await naLoja(plataforma, loja, (c) =>
        c.query('select 1 from membros_loja where not avisar_pedido_pago'),
      );
      expect(rows).toHaveLength(0);
    }
  });

  it('recusa corpo inválido ou com outra pessoa', async () => {
    for (const corpo of [{}, { pedidoPago: 'nao' }, { pedidoPago: false, usuarioId: gerente }]) {
      expect((await salvar(dono, lojaA, corpo)).statusCode).toBe(400);
    }
    expect((await ler(dono, lojaA)).json()).toEqual({ pedidoPago: true });
    expect((await ler(gerente, lojaA)).json()).toEqual({ pedidoPago: true });
  });
});
