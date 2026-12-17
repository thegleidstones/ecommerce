import { describe, expect, it } from 'vitest';
import { solicitarEnvioImagemAparenciaEntradaSchema } from './imagens-aparencia.js';

describe('contrato das imagens da aparência', () => {
  it('aceita tipo e tamanho e recusa campos que são só do produto', () => {
    expect(
      solicitarEnvioImagemAparenciaEntradaSchema.safeParse({ tipo: 'image/png', tamanhoBytes: 10 })
        .success,
    ).toBe(true);
    expect(
      solicitarEnvioImagemAparenciaEntradaSchema.safeParse({
        tipo: 'image/png',
        tamanhoBytes: 10,
        opcaoValorId: null,
      }).success,
    ).toBe(false);
  });

  it('recusa SVG e arquivo acima do limite', () => {
    expect(
      solicitarEnvioImagemAparenciaEntradaSchema.safeParse({
        tipo: 'image/svg+xml',
        tamanhoBytes: 10,
      }).success,
    ).toBe(false);
    expect(
      solicitarEnvioImagemAparenciaEntradaSchema.safeParse({
        tipo: 'image/png',
        tamanhoBytes: 16 * 1024 * 1024,
      }).success,
    ).toBe(false);
  });
});
