import { describe, expect, it } from 'vitest';
import { criarSenhaNovaSchema, lerTokenDoLink } from './senha.js';

describe('senha nova', () => {
  const senha = 'blusa-de-linho-azul';
  const semAtual = criarSenhaNovaSchema(false);

  it('exige a confirmação igual e as regras do contrato', () => {
    expect(semAtual.safeParse({ senhaAtual: '', senha, confirmacao: senha }).success).toBe(true);
    const diferente = semAtual.safeParse({ senhaAtual: '', senha, confirmacao: `${senha} ` });
    expect(diferente.error?.issues).toMatchObject([
      { path: ['confirmacao'], message: 'As senhas não são iguais.' },
    ]);
    const curta = semAtual.safeParse({ senhaAtual: '', senha: 'curta', confirmacao: 'curta' });
    expect(curta.error?.issues[0]?.path).toEqual(['senha']);
  });

  it('na troca logado, exige a senha atual, diferente da nova', () => {
    const problemas = (senhaAtual: string) =>
      criarSenhaNovaSchema(true)
        .safeParse({ senhaAtual, senha, confirmacao: senha })
        .error?.issues.map((p) => p.path[0]);
    expect(problemas('a-antiga')).toBeUndefined();
    expect(problemas('')).toEqual(['senhaAtual']);
    expect(problemas(senha)).toEqual(['senha']);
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
