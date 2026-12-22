import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  listaAuditoriaRespostaSchema,
  registroAuditoriaRespostaSchema,
} from '@ecommerce/contratos';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { comoLojista, criarApp } from '../apoio/app.js';
import { naLoja } from '../apoio/banco.js';

// Histórico da loja (etapa 7, fatia 5b; decisão 0011), numa loja própria: os outros arquivos rodam em
// paralelo no mesmo banco.
const TOTAL = 25;

let app: NestFastifyApplication;
let plataforma: pg.Pool;
const loja = randomUUID();
const dona = randomUUID();
const saiu = randomUUID();
const equipe = randomUUID();

const pedir = (caminho: string) =>
  app.inject({
    method: 'GET',
    url: `/painel/auditoria${caminho}`,
    headers: comoLojista(dona, loja),
  });

async function listar(consulta = '') {
  const resposta = await pedir(consulta);
  expect(resposta.statusCode, resposta.body).toBe(200);
  return listaAuditoriaRespostaSchema.parse(resposta.json());
}

beforeAll(async () => {
  app = await criarApp();
  plataforma = new pg.Pool({ connectionString: inject('bancoE2E').urlPlataforma, max: 2 });
  await naLoja(plataforma, loja, async (c) => {
    await c.query(
      `insert into tenants (id, nome, subdominio, documento, status)
       values ($1, 'Loja Histórico', $2, '11222333000181', 'ativa')`,
      [loja, `hist-${loja.slice(0, 8)}`],
    );
    for (const [id, nome] of [
      [dona, 'Dona Histórico'],
      [saiu, 'Quem Saiu'],
    ]) {
      await c.query('insert into usuarios_lojista (id, nome, email) values ($1, $2, $3)', [
        id,
        nome,
        `${id}@teste.local`,
      ]);
    }
    await c.query(
      `insert into membros_loja (tenant_id, usuario_id, papel) values ($1, $2, 'dono')`,
      [loja, dona],
    );
    // Uma transação só: todas as linhas têm a mesma data, e só o id desempata as páginas.
    await c.query(
      `insert into auditoria_loja (tenant_id, ator_tipo, ator_id, acao)
       select $1, t.tipo, t.ator, 'tema.publicado'
         from (values ('lojista', $2::uuid, 20), ('lojista', $3::uuid, 1),
                      ('equipe', $4::uuid, 3), ('sistema', null, 1)) t(tipo, ator, vezes),
              generate_series(1, t.vezes)`,
      [loja, dona, saiu, equipe],
    );
  });
});

afterAll(async () => {
  await app?.close();
  await plataforma?.end();
});

describe('histórico da loja', () => {
  it('páginas sem repetir nem pular registros de mesma data', async () => {
    const vistos: string[] = [];
    for (const pagina of [1, 2, 3, 4]) {
      const lista = await listar(`?pagina=${pagina}&porPagina=10`);
      expect(lista).toMatchObject({ total: TOTAL, pagina, porPagina: 10 });
      vistos.push(...lista.itens.map((i) => i.id));
    }
    expect(vistos).toHaveLength(TOTAL);
    expect(new Set(vistos).size).toBe(TOTAL);
  });

  it.each([
    ['lojista', 21],
    ['equipe_suporte', 3],
    ['sistema', 1],
  ])('filtra por autor: %s', async (autor, total) => {
    const lista = await listar(`?autor=${autor}`);
    expect(lista.total).toBe(total);
    expect(new Set(lista.itens.map((i) => i.autor))).toEqual(new Set([autor]));
  });

  it('traz o nome de quem está na loja, e nada de quem é da equipe', async () => {
    const resposta = await pedir('?porPagina=100');
    const { itens } = listaAuditoriaRespostaSchema.parse(resposta.json());
    const nomes = (id: string | null) =>
      new Set(itens.filter((i) => i.autorId === id).map((i) => i.autorNome));
    expect(nomes(dona)).toEqual(new Set(['Dona Histórico']));
    expect(nomes(saiu)).toEqual(new Set([null]));
    // Equipe e sistema: sem id nem nome.
    expect(nomes(null)).toEqual(new Set([null]));
    expect(resposta.body).not.toContain(equipe);
    expect(resposta.body).not.toContain('Quem Saiu');

    const daDona = itens.find((i) => i.autorId === dona)!;
    const detalhe = await pedir(`/${daDona.id}`);
    expect(registroAuditoriaRespostaSchema.parse(detalhe.json())).toEqual(daDona);
  });

  it('consulta inválida: 400', async () => {
    for (const consulta of ['?autor=equipe', '?pagina=0', '?porPagina=101']) {
      expect((await pedir(consulta)).statusCode, consulta).toBe(400);
    }
  });
});
