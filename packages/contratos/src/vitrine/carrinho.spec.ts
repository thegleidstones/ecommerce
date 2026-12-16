import { describe, expect, it } from 'vitest';
import {
  adicionarItemCarrinhoSchema,
  alterarItemCarrinhoSchema,
  MAX_UNIDADES_LINHA,
  tokenCarrinhoSchema,
} from './carrinho.js';

describe('contrato do carrinho', () => {
  it('token: 43 caracteres base64url', () => {
    expect(tokenCarrinhoSchema.safeParse('a'.repeat(43)).success).toBe(true);
    expect(tokenCarrinhoSchema.safeParse('a'.repeat(42)).success).toBe(false);
    expect(tokenCarrinhoSchema.safeParse(`${'a'.repeat(42)}=`).success).toBe(false);
    expect(tokenCarrinhoSchema.safeParse(`${'a'.repeat(42)}:`).success).toBe(false);
  });

  it('adicionar: quantidade padrão 1, teto por linha e sem campos extras', () => {
    const variacaoId = '7d3c5a8e-1b2f-4c6d-9e0a-1f2b3c4d5e6f';
    expect(adicionarItemCarrinhoSchema.parse({ variacaoId })).toEqual({
      variacaoId,
      quantidade: 1,
    });
    expect(
      adicionarItemCarrinhoSchema.safeParse({ variacaoId, quantidade: MAX_UNIDADES_LINHA + 1 })
        .success,
    ).toBe(false);
    expect(adicionarItemCarrinhoSchema.safeParse({ variacaoId, precoCentavos: 1 }).success).toBe(
      false,
    );
  });

  it('alterar: quantidade de 1 até o teto (remover é outra rota)', () => {
    expect(alterarItemCarrinhoSchema.safeParse({ quantidade: 0 }).success).toBe(false);
    expect(alterarItemCarrinhoSchema.safeParse({ quantidade: 1.5 }).success).toBe(false);
    expect(alterarItemCarrinhoSchema.safeParse({ quantidade: 3 }).success).toBe(true);
  });
});
