import { describe, expect, it } from 'vitest';
import { opcoesCors } from './cors.js';

describe('opcoesCors', () => {
  it('libera os métodos de escrita usados pelo painel, só para as origens configuradas', () => {
    const opcoes = opcoesCors({ CORS_ORIGINS: ['http://painel.teste'] });
    expect(opcoes.methods).toEqual(expect.arrayContaining(['PUT', 'PATCH', 'DELETE']));
    expect(opcoes).toMatchObject({ origin: ['http://painel.teste'], credentials: true });
  });
});
