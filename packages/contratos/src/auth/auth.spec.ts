import { describe, expect, it } from 'vitest';
import {
  definirSenhaEntradaSchema,
  entrarEntradaSchema,
  segundoFatorEntradaSchema,
  senhaSchema,
} from './auth.js';

describe('senhaSchema', () => {
  it('aceita senha longa e variada', () => {
    expect(senhaSchema.safeParse('vestido-azul-de-linho').success).toBe(true);
  });

  it.each(['curta123', '123456789012', 'Senha1234567', 'aaaaaaaaaaaaaaaa', 'abababababab'])(
    'recusa %s',
    (senha) => {
      expect(senhaSchema.safeParse(senha).success).toBe(false);
    },
  );
});

describe('entrarEntradaSchema', () => {
  it('normaliza o e-mail e não aplica a política de senha no login', () => {
    expect(entrarEntradaSchema.parse({ email: ' Ana@Aurora.Exemplo ', senha: 'x' })).toEqual({
      email: 'ana@aurora.exemplo',
      senha: 'x',
    });
  });
});

describe('segundoFatorEntradaSchema', () => {
  it.each(['123456', ' 123456 ', 'K3M9P-X2C7Q'])('aceita %s', (codigo) => {
    expect(segundoFatorEntradaSchema.safeParse({ codigo }).success).toBe(true);
  });

  it.each(['12345', '1234567', 'abcde', 'k3m9px2c7q'])('recusa %s', (codigo) => {
    expect(segundoFatorEntradaSchema.safeParse({ codigo }).success).toBe(false);
  });
});

describe('definirSenhaEntradaSchema', () => {
  it('exige token de 43 caracteres base64url', () => {
    const senha = 'vestido-azul-de-linho';
    expect(definirSenhaEntradaSchema.safeParse({ convite: 'a'.repeat(43), senha }).success).toBe(
      true,
    );
    expect(definirSenhaEntradaSchema.safeParse({ convite: 'a'.repeat(42), senha }).success).toBe(
      false,
    );
  });
});
