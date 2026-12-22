import { describe, expect, it } from 'vitest';
import { iniciarAcessoAssistidoEntradaSchema } from './acesso-assistido.js';

describe('iniciar o acesso assistido', () => {
  const valido = (entrada: object) =>
    iniciarAcessoAssistidoEntradaSchema.safeParse(entrada).success;

  it('exige um motivo da lista', () => {
    expect(valido({ motivo: 'configuracao' })).toBe(true);
    expect(valido({ motivo: 'curiosidade' })).toBe(false);
    expect(valido({})).toBe(false);
  });

  it('o chamado é opcional e não aceita texto livre', () => {
    expect(valido({ motivo: 'chamado', chamado: 'SUP-1234' })).toBe(true);
    expect(valido({ motivo: 'chamado', chamado: 'ana@exemplo.com' })).toBe(false);
    expect(valido({ motivo: 'chamado', chamado: 'a'.repeat(31) })).toBe(false);
  });
});
