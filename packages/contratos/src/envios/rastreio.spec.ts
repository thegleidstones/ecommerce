import { describe, expect, it } from 'vitest';
import { urlRastreio } from './rastreio.js';

describe('urlRastreio', () => {
  it('monta a página do código e recusa o que não é um identificador', () => {
    expect(urlRastreio('ME220021P96BR')).toBe(
      'https://www.melhorrastreio.com.br/rastreio/ME220021P96BR',
    );
    for (const codigo of ['', '../x', 'a b', 'a?b=1', 'a/b', 'x'.repeat(65)]) {
      expect(urlRastreio(codigo), codigo).toBeNull();
    }
  });
});
