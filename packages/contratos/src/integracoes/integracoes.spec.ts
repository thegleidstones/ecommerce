import { describe, expect, it } from 'vitest';
import { checkoutConflitoSchema } from '../pedidos/checkout.js';
import {
  conectarIntegracaoCorpoSchema,
  conectarIntegracaoSchema,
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
});

describe('checkout sem integração', () => {
  it('409 pagamento_indisponivel', () => {
    expect(checkoutConflitoSchema.safeParse({ motivo: 'pagamento_indisponivel' }).success).toBe(
      true,
    );
  });
});
