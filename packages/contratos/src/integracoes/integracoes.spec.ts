import { describe, expect, it } from 'vitest';
import { checkoutConflitoSchema } from '../pedidos/checkout.js';
import {
  conectarIntegracaoCorpoSchema,
  conectarIntegracaoSchema,
  erroCodigoIntegracaoSchema,
  integracaoRespostaSchema,
} from './integracoes.js';

describe('conectar integração', () => {
  it('o falso não tem credencial e só existe em sandbox', () => {
    expect(conectarIntegracaoSchema.parse({ provedor: 'falso' })).toEqual({
      provedor: 'falso',
      ambiente: 'sandbox',
      credenciais: {},
    });
    expect(
      conectarIntegracaoSchema.safeParse({ provedor: 'falso', ambiente: 'producao' }).success,
    ).toBe(false);
    expect(
      conectarIntegracaoSchema.safeParse({ provedor: 'falso', credenciais: { chave: 'x' } })
        .success,
    ).toBe(false);
  });

  it('provedor desconhecido é recusado', () => {
    expect(conectarIntegracaoSchema.safeParse({ provedor: 'asaas' }).success).toBe(false);
  });

  it('corpo vazio vale; campo a mais não', () => {
    expect(conectarIntegracaoCorpoSchema.parse(undefined)).toEqual({});
    expect(conectarIntegracaoCorpoSchema.safeParse({ provedor: 'falso' }).success).toBe(false);
  });
});

describe('resposta da integração', () => {
  it('não tem campo de credencial', () => {
    expect(Object.keys(integracaoRespostaSchema.shape)).not.toContain('credenciais');
  });

  it('erroCodigo é um código normalizado, nunca texto livre', () => {
    const valido = (codigo: string) => erroCodigoIntegracaoSchema.safeParse(codigo).success;
    expect(valido('credenciais_ilegiveis')).toBe(true);
    expect(valido('erro_desconhecido')).toBe(true);
    expect(valido('a'.repeat(64))).toBe(true);
    expect(valido('a'.repeat(66))).toBe(false);
    expect(valido('')).toBe(false);
    expect(valido('chave invalida')).toBe(false);
    expect(valido('Chave_Invalida')).toBe(false);
    expect(valido('<script>')).toBe(false);
    expect(integracaoRespostaSchema.shape.erroCodigo.safeParse(null).success).toBe(true);
  });
});

describe('checkout sem integração', () => {
  it('409 pagamento_indisponivel', () => {
    expect(checkoutConflitoSchema.safeParse({ motivo: 'pagamento_indisponivel' }).success).toBe(
      true,
    );
  });
});
