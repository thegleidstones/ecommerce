import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SEMENTE } from '../../src/infra/banco/semente/dados.js';
import { comoEquipe, comoLojista, criarApp, ORIGEM_MASTER, ORIGEM_PAINEL } from '../apoio/app.js';

// As rotas do Master só aceitam a origem do Master, e as outras só a do painel (decisão 0011).
const A = SEMENTE.lojas.aurora.id;
const equipe = comoEquipe(SEMENTE.equipe.administrador.id);
const dono = comoLojista(SEMENTE.lojistas.donoAurora.id, A);

const CASOS = [
  {
    area: 'Master',
    leitura: ['/master/lojas', '/%6Daster/lojas', '/m%61ster/lojas?busca=x'],
    escrita: [`/master/lojas/${A}/ativar`, `/%6Daster/lojas/${A}/ativar`],
    ator: equipe,
    aceita: ORIGEM_MASTER,
    recusa: ORIGEM_PAINEL,
  },
  {
    area: 'painel',
    leitura: ['/painel/loja', '/%70ainel/loja'],
    escrita: ['/painel/produtos', '/%70ainel/produtos'],
    ator: dono,
    aceita: ORIGEM_PAINEL,
    recusa: ORIGEM_MASTER,
  },
];

let app: NestFastifyApplication;

beforeAll(async () => {
  app = await criarApp();
});

afterAll(async () => {
  await app?.close();
});

describe.each(CASOS)('origens: rotas do $area', ({ leitura, escrita, ator, aceita, recusa }) => {
  const permitida = (headers: Record<string, unknown>) => headers['access-control-allow-origin'];

  it.each(leitura)('leitura de %s: só a própria origem lê a resposta', async (url) => {
    const pedir = (origin: string) =>
      app.inject({ method: 'GET', url, headers: { ...ator, origin } });
    const certa = await pedir(aceita);
    expect(certa.statusCode).toBe(200);
    expect(permitida(certa.headers)).toBe(aceita);
    expect(certa.headers.vary).toMatch(/origin/i);
    expect(permitida((await pedir(recusa)).headers)).toBeUndefined();
  });

  it.each(escrita)(
    'escrita em %s: a outra origem recebe 403 e nem passa no preflight',
    async (url) => {
      const pedir = (origin: string) =>
        app.inject({ method: 'POST', url, headers: { ...ator, origin }, payload: {} });
      const recusada = await pedir(recusa);
      expect(recusada.statusCode).toBe(403);
      expect(recusada.json<{ message: string }>().message).toBe('Origem não permitida.');
      // Passa da origem (o corpo vazio pode dar 400 depois).
      expect((await pedir(aceita)).statusCode).not.toBe(403);

      const preflight = (origin: string) =>
        app.inject({
          method: 'OPTIONS',
          url,
          headers: { origin, 'access-control-request-method': 'POST' },
        });
      expect(permitida((await preflight(recusa)).headers)).toBeUndefined();
      const liberado = await preflight(aceita);
      expect(liberado.statusCode).toBe(204);
      expect(permitida(liberado.headers)).toBe(aceita);
    },
  );
});
