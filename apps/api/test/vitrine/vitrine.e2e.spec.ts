import { randomBytes, randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { lojaRespostaSchema, lojaVitrineSchema } from '@ecommerce/contratos';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { SEMENTE } from '../../src/infra/banco/semente/dados.js';
import { comoEquipe, criarApp } from '../apoio/app.js';
import { naLoja } from '../apoio/banco.js';
import { comoVitrine, hostDaLoja, ipAleatorio } from '../apoio/vitrine.js';

// Vitrine (decisão 0005): a loja vem só do Host assinado pela loja (BFF), nunca de um id.
const { aurora, brisa } = SEMENTE.lojas;
const admin = SEMENTE.equipe.administrador.id;
const CAMINHO = '/vitrine/loja';

let app: NestFastifyApplication;
let poolPlataforma: pg.Pool;

function pedirLoja(host: string, extras: Record<string, string> = {}) {
  return app.inject({
    method: 'GET',
    url: CAMINHO,
    headers: { ...comoVitrine(host, 'GET', CAMINHO), ...extras },
  });
}

async function cadastrarPendente(): Promise<{ id: string; subdominio: string }> {
  const subdominio = `vitrine-${randomUUID().slice(0, 8)}`;
  const resposta = await app.inject({
    method: 'POST',
    url: '/master/lojas',
    headers: comoEquipe(admin),
    payload: {
      nome: 'Loja da Vitrine',
      subdominio,
      documento: '52998224725',
      dono: { nome: 'Dona da Vitrine', email: `dona-${subdominio}@teste.exemplo` },
    },
  });
  expect(resposta.statusCode).toBe(201);
  return lojaRespostaSchema.parse(resposta.json());
}

beforeAll(async () => {
  app = await criarApp();
  poolPlataforma = new pg.Pool({ connectionString: inject('bancoE2E').urlPlataforma, max: 2 });
});

afterAll(async () => {
  await app?.close();
  await poolPlataforma?.end();
});

describe('vitrine: resolução Host → loja', () => {
  it('cada endereço devolve só a própria loja (Aurora e Brisa)', async () => {
    const respostaA = await pedirLoja(hostDaLoja(aurora.subdominio));
    const respostaB = await pedirLoja(hostDaLoja(brisa.subdominio));
    expect(respostaA.statusCode).toBe(200);
    expect(respostaB.statusCode).toBe(200);
    // O tema da Aurora muda em test/aparencia (arquivos rodam em paralelo): conferido lá.
    expect(lojaVitrineSchema.parse(respostaA.json())).toMatchObject({
      id: aurora.id,
      nome: aurora.nome,
      subdominio: aurora.subdominio,
    });
    expect(Object.keys(respostaA.json()).sort()).toEqual([
      'emailContato',
      'id',
      'nome',
      'subdominio',
      'tema',
    ]);
    expect(lojaVitrineSchema.parse(respostaB.json()).id).toBe(brisa.id);
    expect(respostaA.json()).not.toHaveProperty('documento');
  });

  it('Host com porta e maiúsculas resolve a mesma loja; repetir usa o cache e segue igual', async () => {
    for (let i = 0; i < 3; i++) {
      const resposta = await pedirLoja(`AURORA.Lojas.Teste:8080`);
      expect(resposta.json()).toMatchObject({ id: aurora.id });
    }
  });

  it('endereço desconhecido, reservado ou fora do domínio das lojas: 404', async () => {
    for (const host of [
      hostDaLoja(`nao-existe-${randomUUID().slice(0, 8)}`),
      hostDaLoja('api'),
      hostDaLoja('painel'),
      `aurora.outro.teste`,
      `x.${hostDaLoja(aurora.subdominio)}`,
      'lojas.teste',
    ]) {
      expect((await pedirLoja(host)).statusCode, host).toBe(404);
    }
  });

  it('sem assinatura, com outra chave, vencida ou com Host trocado: 401', async () => {
    const host = hostDaLoja(aurora.subdominio);
    const remoteAddress = ipAleatorio();
    const pedir = (headers: Record<string, string>) =>
      app.inject({ method: 'GET', url: CAMINHO, headers, remoteAddress });

    expect((await pedir({ host })).statusCode).toBe(401);
    expect(
      (await pedir(comoVitrine(host, 'GET', CAMINHO, { chave: randomBytes(32) }))).statusCode,
    ).toBe(401);
    expect(
      (await pedir(comoVitrine(host, 'GET', CAMINHO, { momento: Date.now() - 5 * 60_000 })))
        .statusCode,
    ).toBe(401);
    // Assinado para a Aurora, mas com o Host da Brisa no cabeçalho: não vira a Brisa.
    const trocado = await pedir({
      ...comoVitrine(host, 'GET', CAMINHO),
      'x-vitrine-host': hostDaLoja(brisa.subdominio),
    });
    expect(trocado.statusCode).toBe(401);
  });

  it('passado o teto de assinaturas inválidas do mesmo IP, responde 429', async () => {
    const remoteAddress = ipAleatorio();
    const codigos: number[] = [];
    for (let i = 0; i < 32; i++) {
      const resposta = await app.inject({ method: 'GET', url: CAMINHO, remoteAddress });
      codigos.push(resposta.statusCode);
    }
    expect(codigos.slice(0, 30).every((c) => c === 401)).toBe(true);
    expect(codigos.slice(30)).toEqual([429, 429]);
    // Outro IP não é afetado.
    const outro = await app.inject({ method: 'GET', url: CAMINHO, remoteAddress: ipAleatorio() });
    expect(outro.statusCode).toBe(401);
  });

  it('loja pendente responde o mesmo 404 da desconhecida; ao ativar, aparece na hora', async () => {
    const loja = await cadastrarPendente();
    const pendente = await pedirLoja(hostDaLoja(loja.subdominio));
    const desconhecida = await pedirLoja(hostDaLoja(`nao-existe-${randomUUID().slice(0, 8)}`));
    expect(pendente.statusCode).toBe(404);
    expect(pendente.json()).toEqual(desconhecida.json());

    // A primeira consulta guardou "pendente" no cache; ativar pelo Master limpa o cache.
    const ativacao = await app.inject({
      method: 'POST',
      url: `/master/lojas/${loja.id}/ativar`,
      headers: comoEquipe(admin),
    });
    expect(ativacao.statusCode).toBe(200);
    const ativa = await pedirLoja(hostDaLoja(loja.subdominio));
    expect(ativa.statusCode).toBe(200);
    expect(ativa.json()).toMatchObject({ id: loja.id });
  });

  it('loja suspensa: 404, sem revelar a suspensão', async () => {
    const loja = await cadastrarPendente();
    await naLoja(poolPlataforma, loja.id, (c) =>
      c.query(
        `update tenants set status = 'suspensa', suspensa_em = now(), motivo_suspensao = 'outro'
          where id = $1`,
        [loja.id],
      ),
    );
    const resposta = await pedirLoja(hostDaLoja(loja.subdominio));
    expect(resposta.statusCode).toBe(404);
    expect(JSON.stringify(resposta.json())).not.toMatch(/suspens/i);
  });
});
