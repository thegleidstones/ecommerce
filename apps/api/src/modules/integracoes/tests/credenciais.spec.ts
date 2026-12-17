import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CofreSegredosLocal } from '../../../infra/auth/cofre-segredos.js';
import {
  cifrarCredenciais,
  contextoCredenciais,
  CredenciaisIlegiveisError,
  decifrarCredenciais,
  dicaDaCredencial,
} from '../credenciais.js';

const cofre = new CofreSegredosLocal(`v1:${randomBytes(32).toString('base64')}`);
const LOJA_A = '11111111-1111-4111-8111-111111111111';
const LOJA_B = '22222222-2222-4222-8222-222222222222';
const dono = { tenantId: LOJA_A, categoria: 'pagamento' as const, provedor: 'falso' };
const SEGREDO = { chaveApi: 'segredo-da-loja-a-123456' };

describe('credenciais das integrações', () => {
  it('contexto amarra loja, categoria e provedor', () => {
    expect(contextoCredenciais(LOJA_A, 'pagamento', 'falso')).toBe(
      `integracao:${LOJA_A}:pagamento:falso`,
    );
  });

  it('cifra sem deixar o segredo legível e decifra na mesma loja', () => {
    const cifrado = cifrarCredenciais(cofre, dono, SEGREDO);
    expect(cifrado).not.toContain(SEGREDO.chaveApi);
    expect(decifrarCredenciais(cofre, dono, cifrado)).toEqual(SEGREDO);
  });

  it('a credencial da loja A não decifra como da B, nem como outro provedor', () => {
    const cifrado = cifrarCredenciais(cofre, dono, SEGREDO);
    expect(() => decifrarCredenciais(cofre, { ...dono, tenantId: LOJA_B }, cifrado)).toThrow(
      CredenciaisIlegiveisError,
    );
    expect(() => decifrarCredenciais(cofre, { ...dono, provedor: 'asaas' }, cifrado)).toThrow(
      CredenciaisIlegiveisError,
    );
  });

  it('o erro não traz pedaço do segredo', () => {
    const cifrado = cifrarCredenciais(cofre, dono, SEGREDO);
    try {
      decifrarCredenciais(cofre, { ...dono, tenantId: LOJA_B }, cifrado);
    } catch (erro) {
      expect(String(erro)).not.toContain(SEGREDO.chaveApi);
      expect((erro as Error).message).toBe('Credenciais da integração ilegíveis.');
    }
  });

  it('a dica mostra só o fim de chaves longas', () => {
    expect(dicaDaCredencial('$aact_0123456789abcd')).toBe('…abcd');
    expect(dicaDaCredencial('curta')).toBeNull();
  });
});
