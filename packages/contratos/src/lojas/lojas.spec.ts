import { describe, expect, it } from 'vitest';
import {
  cadastrarLojaEntradaSchema,
  documentoSchema,
  mascararDocumento,
  subdominioSchema,
  suspenderLojaEntradaSchema,
} from './lojas.js';

describe('subdominioSchema', () => {
  it.each(['aurora', 'brisa-acessorios', 'loja123', 'abc'])('aceita %s', (valor) => {
    expect(subdominioSchema.parse(valor)).toBe(valor);
  });

  it('normaliza para minúsculas', () => {
    expect(subdominioSchema.parse(' Aurora ')).toBe('aurora');
  });

  it.each(['www', 'api', 'painel', 'master', 'admin', 'mail', 'status', 'docs'])(
    'recusa o nome reservado %s',
    (valor) => {
      expect(subdominioSchema.safeParse(valor).success).toBe(false);
    },
  );

  it.each(['ab', '-aurora', 'aurora-', 'au--rora', 'aurora.modas', 'auróra', 'a'.repeat(41)])(
    'recusa o formato inválido %s',
    (valor) => {
      expect(subdominioSchema.safeParse(valor).success).toBe(false);
    },
  );
});

describe('documentoSchema', () => {
  it('aceita CPF e CNPJ válidos, com ou sem pontuação, e devolve só dígitos', () => {
    expect(documentoSchema.parse('529.982.247-25')).toBe('52998224725');
    expect(documentoSchema.parse('11.222.333/0001-81')).toBe('11222333000181');
  });

  it.each(['52998224724', '11111111111', '11222333000180', '123'])('recusa %s', (valor) => {
    expect(documentoSchema.safeParse(valor).success).toBe(false);
  });
});

describe('mascararDocumento', () => {
  it('oculta as pontas do CPF', () => {
    expect(mascararDocumento('52998224725')).toBe('***.982.247-**');
  });

  it('mostra o CNPJ formatado', () => {
    expect(mascararDocumento('11222333000181')).toBe('11.222.333/0001-81');
  });
});

describe('suspenderLojaEntradaSchema', () => {
  it('exige um motivo da lista e descarta texto livre', () => {
    expect(
      suspenderLojaEntradaSchema.parse({ motivo: 'falta_pagamento', detalhe: 'Ana não pagou' }),
    ).toEqual({ motivo: 'falta_pagamento' });
    for (const entrada of [{}, { motivo: null }, { motivo: 'porque sim' }]) {
      expect(suspenderLojaEntradaSchema.safeParse(entrada).success).toBe(false);
    }
  });
});

describe('cadastrarLojaEntradaSchema', () => {
  it('valida a entrada completa', () => {
    const entrada = cadastrarLojaEntradaSchema.parse({
      nome: ' Aurora Modas ',
      subdominio: 'Aurora',
      documento: '11.222.333/0001-81',
      dono: { nome: ' Ana Aurora ', email: ' Ana@Aurora.Exemplo ' },
    });
    expect(entrada).toEqual({
      nome: 'Aurora Modas',
      subdominio: 'aurora',
      documento: '11222333000181',
      dono: { nome: 'Ana Aurora', email: 'ana@aurora.exemplo' },
    });
  });

  it('exige o dono com e-mail válido', () => {
    const base = { nome: 'Aurora', subdominio: 'aurora', documento: '11222333000181' };
    expect(cadastrarLojaEntradaSchema.safeParse(base).success).toBe(false);
    expect(
      cadastrarLojaEntradaSchema.safeParse({ ...base, dono: { nome: 'Ana', email: 'ana' } })
        .success,
    ).toBe(false);
  });
});
