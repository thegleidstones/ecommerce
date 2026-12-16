import { describe, expect, it } from 'vitest';
import {
  centavosParaTexto,
  formatarReais,
  inteiroOuNulo,
  textoOuNulo,
  textoParaCentavos,
} from './formatos';

describe('textoParaCentavos', () => {
  it.each([
    ['129,90', 12990],
    ['129,9', 12990],
    ['129', 12900],
    ['0,05', 5],
    ['1.299,90', 129990],
    ['R$ 1.299,90', 129990],
    ['R$ 129,90', 12990],
    ['129.90', 12990],
  ])('"%s" vira %i centavos', (texto, centavos) => {
    expect(textoParaCentavos(texto)).toBe(centavos);
  });

  it('vazio vira null', () => {
    expect(textoParaCentavos('  ')).toBeNull();
  });

  it.each(['12,345', 'abc', '1.29.9', '-10', '1,2,3'])('"%s" é inválido', (texto) => {
    expect(textoParaCentavos(texto)).toBeNaN();
  });
});

describe('centavosParaTexto', () => {
  it('formata para edição', () => {
    expect(centavosParaTexto(12990)).toBe('129,90');
    expect(centavosParaTexto(5)).toBe('0,05');
    expect(centavosParaTexto(null)).toBe('');
  });

  it('ida e volta preserva o valor', () => {
    for (const c of [0, 1, 99, 100, 12990, 999999]) {
      expect(textoParaCentavos(centavosParaTexto(c))).toBe(c);
    }
  });
});

describe('formatarReais', () => {
  it('usa o formato brasileiro', () => {
    expect(formatarReais(129990).replace(/\s/g, ' ')).toBe('R$ 1.299,90');
  });
});

describe('campos de formulário', () => {
  it('inteiroOuNulo', () => {
    expect(inteiroOuNulo('')).toBeNull();
    expect(inteiroOuNulo('250')).toBe(250);
    expect(inteiroOuNulo('2,5')).toBe(2.5);
    expect(inteiroOuNulo('x')).toBeNaN();
  });

  it('textoOuNulo', () => {
    expect(textoOuNulo('  ')).toBeNull();
    expect(textoOuNulo('Malwee')).toBe('Malwee');
  });
});
