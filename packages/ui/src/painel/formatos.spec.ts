import { describe, expect, it } from 'vitest';
import { formatarDataHora, formatarNumero } from './formatos.js';

describe('formatos comuns', () => {
  it('formata número com separador de milhar', () => {
    expect(formatarNumero(1234)).toBe('1.234');
  });

  it('formata data e hora no fuso de São Paulo', () => {
    expect(formatarDataHora('2026-12-23T01:30:00.000Z')).toBe('22/12/2026, 22:30');
  });
});
