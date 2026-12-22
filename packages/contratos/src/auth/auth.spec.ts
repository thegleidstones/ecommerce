import { describe, expect, it } from 'vitest';
import {
  definirSenhaEntradaSchema,
  pedirRedefinicaoEntradaSchema,
  redefinirSenhaEntradaSchema,
  trocarSenhaEntradaSchema,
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

describe('redefinição de senha', () => {
  it('normaliza o e-mail do pedido e recusa o malformado', () => {
    expect(pedirRedefinicaoEntradaSchema.parse({ email: ' Ana@Aurora.Exemplo ' })).toEqual({
      email: 'ana@aurora.exemplo',
    });
    expect(pedirRedefinicaoEntradaSchema.safeParse({ email: 'ana' }).success).toBe(false);
  });

  it('exige o token no formato do link e a política de senha nova', () => {
    const token = 'a'.repeat(43);
    const valida = (entrada: unknown) => redefinirSenhaEntradaSchema.safeParse(entrada).success;
    expect(valida({ token, senha: 'vestido-azul-de-linho' })).toBe(true);
    expect(valida({ token: `${token}a`, senha: 'vestido-azul-de-linho' })).toBe(false);
    expect(valida({ token, senha: 'curta' })).toBe(false);
  });
});

describe('trocarSenhaEntradaSchema', () => {
  it('aplica a política só à senha nova, que precisa ser diferente da atual', () => {
    const senhaNova = 'vestido-azul-de-linho';
    const valida = (senhaAtual: string, nova = senhaNova) =>
      trocarSenhaEntradaSchema.safeParse({ senhaAtual, senhaNova: nova }).success;
    expect(valida('curta')).toBe(true);
    expect(valida(senhaNova)).toBe(false);
    expect(valida('curta', 'outra')).toBe(false);
    expect(valida('')).toBe(false);
  });
});
