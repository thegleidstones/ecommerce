import { describe, expect, it } from 'vitest';
import { avisosContaSchema } from './avisos.js';

describe('avisosContaSchema', () => {
  it('aceita ligado e desligado', () => {
    for (const pedidoPago of [true, false]) {
      expect(avisosContaSchema.parse({ pedidoPago })).toEqual({ pedidoPago });
    }
  });

  it.each([
    ['sem o campo', {}],
    ['nulo', { pedidoPago: null }],
    ['texto', { pedidoPago: 'false' }],
    // A pessoa vem da sessão, nunca do corpo.
    ['campo a mais', { pedidoPago: true, usuarioId: 'x' }],
  ])('recusa: %s', (_caso, valor) => {
    expect(avisosContaSchema.safeParse(valor).success).toBe(false);
  });
});
