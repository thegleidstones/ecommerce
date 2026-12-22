import { describe, expect, it } from 'vitest';
import { lerConvite, senhaNovaSchema } from './senha';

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

  it('lê o convite do fragmento; ausente ou malformado vira null', () => {
    const token = `${'aB3_-'.repeat(8)}xyz`;
    expect(lerConvite(`#convite=${token}`)).toBe(token);
    for (const fragmento of ['', '#', '#convite=', '#convite=curto', `#outro=${token}`]) {
      expect(lerConvite(fragmento), fragmento).toBeNull();
    }
  });
});
