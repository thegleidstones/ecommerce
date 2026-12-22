import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { lojaVitrineSchema } from '@ecommerce/contratos';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { comoLojista, criarApp } from '../apoio/app.js';
import { naLoja } from '../apoio/banco.js';
import { comoVitrine, hostDaLoja } from '../apoio/vitrine.js';

// E-mail de contato da loja (etapa 6, fatia 2b; decisão 0010). Lojas próprias: os outros arquivos
// rodam em paralelo no mesmo banco.
const CAMINHO = '/painel/loja/contato';
const EMAIL = 'contato@loja.exemplo';

interface LojaTeste {
  id: string;
  subdominio: string;
  dono: string;
  gerente: string;
  operador: string;
  somente_leitura: string;
}

let app: NestFastifyApplication;
let poolApp: pg.Pool;
let poolPlataforma: pg.Pool;
let loja: LojaTeste;

async function novaLoja(): Promise<LojaTeste> {
  const subdominio = `contato-${randomUUID().slice(0, 8)}`;
  const { rows } = await poolPlataforma.query<{ id: string }>(
    `insert into tenants (nome, subdominio, documento, status)
     values ('Loja Contato', $1, '11222333000181', 'ativa') returning id`,
    [subdominio],
  );
  const id = rows[0]!.id;
  const usuarios = {
    dono: randomUUID(),
    gerente: randomUUID(),
    operador: randomUUID(),
    somente_leitura: randomUUID(),
  };
  for (const [papel, usuario] of Object.entries(usuarios)) {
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
  return { id, subdominio, ...usuarios };
}

const ler = async (como = loja.dono) =>
  app.inject({ method: 'GET', url: CAMINHO, headers: comoLojista(como, loja.id) });

const salvar = (email: unknown, como = loja.dono) =>
  app.inject({
    method: 'PUT',
    url: CAMINHO,
    headers: comoLojista(como, loja.id),
    payload: { email },
  });

/** Eventos e auditoria do contato, na ordem. */
const registros = () =>
  naLoja(poolApp, loja.id, async (c) => ({
    eventos: (
      await c.query<{ agregado_id: string; dados: unknown; chave_idempotencia: string }>(
        "select agregado_id, dados, chave_idempotencia from outbox_eventos where tipo = 'loja.contato_alterado'",
      )
    ).rows,
    auditoria: (
      await c.query<{ ator_id: string; alvo: string; dados: { mudanca: string } }>(
        "select ator_id, alvo, dados from auditoria_loja where acao = 'loja.contato_alterado' order by criado_em, id",
      )
    ).rows,
  }));

async function contatoNaVitrine({ subdominio }: LojaTeste): Promise<string | null> {
  const resposta = await app.inject({
    method: 'GET',
    url: '/vitrine/loja',
    headers: comoVitrine(hostDaLoja(subdominio), 'GET', '/vitrine/loja'),
  });
  expect(resposta.statusCode, resposta.body).toBe(200);
  return lojaVitrineSchema.parse(resposta.json()).emailContato;
}

beforeAll(async () => {
  app = await criarApp();
  const banco = inject('bancoE2E');
  poolApp = new pg.Pool({ connectionString: banco.urlApp, max: 2 });
  poolPlataforma = new pg.Pool({ connectionString: banco.urlPlataforma, max: 2 });
});

afterAll(async () => {
  await app?.close();
  await Promise.all([poolApp?.end(), poolPlataforma?.end()]);
});

beforeEach(async () => {
  loja = await novaLoja();
});

describe('contato da loja', () => {
  it('definir, trocar, repetir e limpar: a vitrine acompanha, e repetir não grava nada', async () => {
    const inicial = await ler();
    expect(inicial.json()).toEqual({ email: null });
    expect(inicial.headers['cache-control']).toBe('no-store');

    // Limpar o que já está vazio também não grava.
    for (const [email, esperado] of [
      [null, null],
      [` ${EMAIL.toUpperCase()} `, EMAIL],
      [EMAIL, EMAIL],
      ['outro@loja.exemplo', 'outro@loja.exemplo'],
      [null, null],
      [null, null],
    ]) {
      const resposta = await salvar(email);
      expect(resposta.statusCode, resposta.body).toBe(200);
      expect(resposta.json()).toEqual({ email: esperado });
      expect((await ler()).json()).toEqual({ email: esperado });
      expect(await contatoNaVitrine(loja)).toBe(esperado);
    }

    const { eventos, auditoria } = await registros();
    expect(auditoria.map((a) => a.dados)).toEqual([
      { mudanca: 'definido' },
      { mudanca: 'alterado' },
      { mudanca: 'removido' },
    ]);
    expect(auditoria[0]).toMatchObject({ ator_id: loja.dono, alvo: `loja:${loja.id}` });
    expect(eventos).toHaveLength(3);
    expect(eventos[0]).toMatchObject({ agregado_id: loja.id, dados: {} });
    // O endereço pode ser pessoal: fora do evento e da auditoria.
    expect(JSON.stringify([eventos, auditoria])).not.toContain('@');
  });

  it('só dono e gerente alteram; todos os papéis leem', async () => {
    expect((await salvar(EMAIL, loja.gerente)).statusCode).toBe(200);
    for (const papel of ['operador', 'somente_leitura'] as const) {
      expect((await salvar(null, loja[papel])).statusCode, papel).toBe(403);
      expect((await ler(loja[papel])).json(), papel).toEqual({ email: EMAIL });
    }
  });

  it.each(['', 'sem-arroba', 'a@x.com\r\nBcc: b@x.com', 'Loja <a@x.com>', undefined])(
    'recusa %j com 400, sem gravar',
    async (email) => {
      expect((await salvar(email)).statusCode).toBe(400);
      expect((await ler()).json()).toEqual({ email: null });
    },
  );

  it('duas primeiras gravações simultâneas: as duas passam, e a segunda vê a primeira', async () => {
    const respostas = await Promise.all([salvar('um@loja.exemplo'), salvar('dois@loja.exemplo')]);
    expect(respostas.map((r) => r.statusCode)).toEqual([200, 200]);
    expect(['um@loja.exemplo', 'dois@loja.exemplo']).toContain(
      (await ler()).json<{ email: string }>().email,
    );
    const { eventos, auditoria } = await registros();
    expect(auditoria.map((a) => a.dados.mudanca).sort()).toEqual(['alterado', 'definido']);
    expect(eventos).toHaveLength(2);
  });

  it('o mesmo valor enviado duas vezes ao mesmo tempo grava uma vez só', async () => {
    const respostas = await Promise.all([salvar(EMAIL), salvar(EMAIL)]);
    expect(respostas.map((r) => r.statusCode)).toEqual([200, 200]);
    const { eventos, auditoria } = await registros();
    expect(auditoria.map((a) => a.dados)).toEqual([{ mudanca: 'definido' }]);
    expect(eventos).toHaveLength(1);
  });

  it('o contato de uma loja não aparece na outra', async () => {
    const outra = await novaLoja();
    await salvar(EMAIL);
    expect(await contatoNaVitrine(loja)).toBe(EMAIL);
    expect(await contatoNaVitrine(outra)).toBeNull();
    const daOutra = await app.inject({
      method: 'GET',
      url: CAMINHO,
      headers: comoLojista(outra.dono, outra.id),
    });
    expect(daOutra.json()).toEqual({ email: null });
    const cruzada = await app.inject({
      method: 'PUT',
      url: CAMINHO,
      headers: comoLojista(outra.dono, loja.id),
      payload: { email: null },
    });
    expect([403, 404]).toContain(cruzada.statusCode);
    expect((await ler()).json()).toEqual({ email: EMAIL });
  });
});
