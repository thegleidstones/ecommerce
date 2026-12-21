import { describe, expect, it } from 'vitest';
import { freteLojaSchema } from './frete.js';

const REMETENTE = {
  nome: 'Aurora Modas',
  documento: '11.222.333/0001-81',
  telefone: '(11) 98765-4321',
  email: 'Envios@Aurora.exemplo',
  endereco: {
    cep: '01310-100',
    logradouro: 'Av. Paulista',
    numero: '1000',
    bairro: 'Bela Vista',
    cidade: 'São Paulo',
    uf: 'SP',
  },
};

describe('dados de envio da loja', () => {
  it('normaliza documento, telefone, e-mail e CEP', () => {
    const lido = freteLojaSchema.parse({ remetente: REMETENTE, contingencia: null });
    expect(lido.remetente).toMatchObject({
      documento: '11222333000181',
      telefone: '11987654321',
      email: 'envios@aurora.exemplo',
      endereco: { cep: '01310100' },
    });
  });

  it('contingência: valor e prazo juntos, ou nenhum', () => {
    const vale = (contingencia: unknown) =>
      freteLojaSchema.safeParse({ remetente: REMETENTE, contingencia }).success;
    expect(vale({ valorCentavos: 2500, prazoDias: 10 })).toBe(true);
    expect(vale({ valorCentavos: 2500 })).toBe(false);
    expect(vale({ prazoDias: 10 })).toBe(false);
    expect(vale({ valorCentavos: -1, prazoDias: 10 })).toBe(false);
    expect(vale(undefined)).toBe(false);
  });

  it('recusa documento inválido e campo a mais', () => {
    const vale = (extra: Record<string, unknown>) =>
      freteLojaSchema.safeParse({ remetente: { ...REMETENTE, ...extra }, contingencia: null })
        .success;
    expect(vale({ inscricaoEstadual: 'ISENTO' })).toBe(true);
    expect(vale({ documento: '11222333000180' })).toBe(false);
    expect(vale({ tenantId: 'x' })).toBe(false);
  });
});
