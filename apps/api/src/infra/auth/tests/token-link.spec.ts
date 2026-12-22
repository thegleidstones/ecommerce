import { randomUUID } from 'node:crypto';
import { tokenConviteSchema, tokenRedefinicaoSchema } from '@ecommerce/contratos';
import { describe, expect, it } from 'vitest';
import { tokenDaRedefinicao, tokenDoConvite } from '../token-link.js';

const chave = (letra: string) => `v1:${Buffer.alloc(32, letra).toString('base64')}`;

describe('token do link de convite', () => {
  it('é estável por id, no formato do contrato, e muda com o id e com a chave', () => {
    const id = randomUUID();
    const token = tokenDoConvite(chave('a'), id);
    expect(tokenConviteSchema.safeParse(token).success).toBe(true);
    expect(tokenDoConvite(chave('a'), id)).toBe(token);
    expect(tokenDoConvite(chave('a'), randomUUID())).not.toBe(token);
    expect(tokenDoConvite(chave('b'), id)).not.toBe(token);
  });

  it('convite e redefinição têm subchaves diferentes, e o valor de cada um não muda', () => {
    const id = '0b0f7a52-6f3c-4c55-9b0e-1d2f3a4b5c6d';
    // Valores fixos: mudar o cálculo invalidaria os links já enviados.
    expect(tokenDoConvite(chave('a'), id)).toBe('5kTisYylERjDtHEJyKzJ_aIDVMA8VFkADbM9ifOsluo');
    const redefinicao = tokenDaRedefinicao(chave('a'), id);
    expect(redefinicao).toBe('qo0oLln1XxAznuI8YaS9MmgpRa6UW7tGATgSFUPNKtc');
    expect(tokenRedefinicaoSchema.safeParse(redefinicao).success).toBe(true);
  });

  it('recusa chave malformada, sem repeti-la no erro', () => {
    expect(() => tokenDoConvite('v1:curta', randomUUID())).toThrow('CHAVE_SEGREDOS inválida.');
  });
});
