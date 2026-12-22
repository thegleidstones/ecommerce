import { describe, expect, it } from 'vitest';
import { lerTokenDoLink, senhaNovaSchema } from './senha';

describe('senha nova', () => {
  const senha = 'blusa-de-linho-azul';

  it('exige a confirmação igual e as regras do contrato', () => {
    expect(senhaNovaSchema.safeParse({ senha, confirmacao: senha }).success).toBe(true);
    const diferente = senhaNovaSchema.safeParse({ senha, confirmacao: `${senha} ` });
    expect(diferente.error?.issues).toMatchObject([
      { path: ['confirmacao'], message: 'As senhas não são iguais.' },
    ]);
    const curta = senhaNovaSchema.safeParse({ senha: 'curta', confirmacao: 'curta' });
    expect(curta.error?.issues[0]?.path).toEqual(['senha']);
  });

  it('lê o token do fragmento; ausente, com outro nome ou malformado vira null', () => {
    const token = `${'aB3_-'.repeat(8)}xyz`;
    expect(lerTokenDoLink(`#convite=${token}`, 'convite')).toBe(token);
    expect(lerTokenDoLink(`#token=${token}`, 'token')).toBe(token);
    expect(lerTokenDoLink(`#convite=${token}`, 'token')).toBeNull();
    for (const fragmento of ['', '#', '#convite=', '#convite=curto', `#outro=${token}`]) {
      expect(lerTokenDoLink(fragmento, 'convite'), fragmento).toBeNull();
    }
  });
});
