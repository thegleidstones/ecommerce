import { describe, expect, it } from 'vitest';
import {
  chaveNfeValida,
  compraEnvioEntradaSchema,
  documentoEnvioSchema,
  envioPainelSchema,
} from './envios.js';

/** Chave com o dígito verificador certo (o último). */
const CHAVE = '35261200000000000000005500100000000110000006';

describe('chave da NF-e', () => {
  it('confere o dígito verificador (módulo 11)', () => {
    expect(chaveNfeValida(CHAVE)).toBe(true);
    expect(chaveNfeValida(`${CHAVE.slice(0, 43)}7`)).toBe(false);
    expect(chaveNfeValida(CHAVE.slice(0, 43))).toBe(false);
    expect(chaveNfeValida(`${CHAVE.slice(0, 43)}a`)).toBe(false);
  });

  it('aceita a chave com espaços e devolve só os dígitos', () => {
    const espacada = CHAVE.match(/.{1,4}/g)!.join(' ');
    expect(documentoEnvioSchema.parse({ tipo: 'nfe', chave: espacada })).toEqual({
      tipo: 'nfe',
      chave: CHAVE,
    });
  });
});

describe('documento do envio', () => {
  it('declaração sem chave; NF-e exige chave válida', () => {
    expect(documentoEnvioSchema.safeParse({ tipo: 'declaracao' }).success).toBe(true);
    expect(documentoEnvioSchema.safeParse({ tipo: 'declaracao', chave: CHAVE }).success).toBe(
      false,
    );
    expect(documentoEnvioSchema.safeParse({ tipo: 'nfe' }).success).toBe(false);
    expect(
      documentoEnvioSchema.safeParse({ tipo: 'nfe', chave: `${CHAVE.slice(0, 43)}1` }).success,
    ).toBe(false);
    expect(documentoEnvioSchema.safeParse({ tipo: 'cte', chave: CHAVE }).success).toBe(false);
  });

  it('a compra não aceita campo a mais', () => {
    expect(
      compraEnvioEntradaSchema.safeParse({ documento: { tipo: 'declaracao' }, servicoId: '1' })
        .success,
    ).toBe(true);
    expect(
      compraEnvioEntradaSchema.safeParse({ documento: { tipo: 'declaracao' }, valor: 1 }).success,
    ).toBe(false);
  });

  it('o envio do painel não tem campo para a chave inteira nem para o id externo', () => {
    const chaves = [
      ...Object.keys(envioPainelSchema.shape),
      ...Object.keys(envioPainelSchema.shape.documento.shape),
      ...Object.keys(envioPainelSchema.shape.etiquetas.element.shape),
    ];
    expect(chaves).not.toContain('chave');
    expect(chaves).not.toContain('idExterno');
  });
});
