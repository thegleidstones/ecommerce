import { randomUUID } from 'node:crypto';
import { tokenConviteSchema } from '@ecommerce/contratos';
import { describe, expect, it } from 'vitest';
import { tokenDoConvite } from '../token-link.js';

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

  it('recusa chave malformada, sem repeti-la no erro', () => {
    expect(() => tokenDoConvite('v1:curta', randomUUID())).toThrow('CHAVE_SEGREDOS inválida.');
  });
});
