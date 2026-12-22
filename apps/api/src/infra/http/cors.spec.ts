import { describe, expect, it } from 'vitest';
import { opcoesCors, origensDaRota } from './cors.js';

const PAINEL = ['http://painel.teste'];
const MASTER = ['http://master.teste'];
const ORIGENS = { CORS_ORIGINS: PAINEL, MASTER_ORIGINS: MASTER };
const daRota = (url: string, rota?: string) =>
  origensDaRota(ORIGENS, { url, routeOptions: { url: rota } });

describe('origensDaRota', () => {
  it('separa o Master das outras rotas pela rota encontrada, não pela URL', () => {
    expect(daRota('/master/lojas', '/master/lojas')).toEqual(MASTER);
    expect(daRota('/%6Daster/lojas', '/master/lojas')).toEqual(MASTER);
    expect(daRota('/painel/loja', '/painel/loja')).toEqual(PAINEL);
    expect(daRota('/painel/loja?x=/master/', '/painel/loja')).toEqual(PAINEL);
  });

  it('no preflight e no 404, usa o caminho decodificado', () => {
    for (const rota of ['*', undefined]) {
      expect(daRota('/master/lojas?busca=1', rota)).toEqual(MASTER);
      expect(daRota('/%6Daster/lojas', rota)).toEqual(MASTER);
      expect(daRota('/master%2Flojas', rota)).toEqual(MASTER);
      expect(daRota('/painel/loja', rota)).toEqual(PAINEL);
      expect(daRota('/masterizar', rota)).toEqual(PAINEL);
      expect(daRota('/%E0%A4%A', rota)).toEqual([]);
    }
  });
});

describe('opcoesCors', () => {
  it('libera os métodos de escrita usados pelos painéis, com cookies', () => {
    let opcoes: unknown;
    opcoesCors(ORIGENS)({ url: '/painel/loja', routeOptions: { url: '/painel/loja' } }, (_, o) => {
      opcoes = o;
    });
    expect(opcoes).toEqual({
      origin: PAINEL,
      credentials: true,
      methods: expect.arrayContaining(['PUT', 'PATCH', 'DELETE']) as unknown,
    });
  });
});
