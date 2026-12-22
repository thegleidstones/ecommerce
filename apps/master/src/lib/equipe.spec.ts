import {
  type AcessoPessoa,
  equipePode,
  type PapelEquipe,
  tokenLinkEquipeSchema,
} from '@ecommerce/contratos';
import { lerTokenDoLink } from '@ecommerce/ui/painel';
import { describe, expect, it } from 'vitest';
import { ErroApi } from './api';
import {
  acoesDaPessoa,
  emailRepetido,
  montarLink,
  situacaoDaPessoa,
  textosDaReativacao,
} from './equipe';
import type { Pode } from './lojas';

const papel =
  (nome: PapelEquipe): Pode =>
  (permissao) =>
    equipePode(nome, permissao);

function acoes(
  pessoa: { ativo?: boolean; acesso?: AcessoPessoa; id?: string },
  nome: PapelEquipe = 'administrador',
) {
  const todas = acoesDaPessoa(
    { id: 'outra', ativo: true, acesso: 'completo', ...pessoa },
    'eu',
    papel(nome),
  );
  return Object.entries(todas)
    .filter(([, pode]) => pode)
    .map(([acao]) => acao);
}

describe('ações por situação e papel', () => {
  it.each([
    ['completo', ['mudarPapel', 'desativar', 'gerarLink', 'refazerSegundoFator']],
    ['bloqueado', ['mudarPapel', 'desativar', 'gerarLink', 'refazerSegundoFator']],
    ['aguardando_segundo_fator', ['mudarPapel', 'desativar', 'gerarLink', 'refazerSegundoFator']],
    ['aguardando_senha', ['mudarPapel', 'desativar', 'gerarLink']],
  ] as const)('pessoa ativa, %s', (acesso, esperado) => {
    expect(acoes({ acesso })).toEqual(esperado);
  });

  it('desativada: sem link até reativar', () => {
    expect(acoes({ ativo: false })).toEqual(['mudarPapel', 'reativar']);
  });

  it('nada na própria ficha nem para os outros papéis', () => {
    expect(acoes({ id: 'eu' })).toEqual([]);
    for (const nome of ['financeiro', 'suporte', 'somente_leitura'] as const) {
      expect(acoes({}, nome)).toEqual([]);
      expect(acoes({ ativo: false }, nome)).toEqual([]);
    }
  });
});

describe('situação', () => {
  it('desativada vale mais que o acesso', () => {
    expect(situacaoDaPessoa({ ativo: false, acesso: 'completo' }).rotulo).toBe('Desativada');
    expect(situacaoDaPessoa({ ativo: true, acesso: 'completo' }).rotulo).toBe('Ativa');
    expect(situacaoDaPessoa({ ativo: true, acesso: 'bloqueado' }).rotulo).toBe('Bloqueada');
  });
});

describe('reativar', () => {
  it.each([
    ['completo', 'o aplicativo de antes voltam a valer'],
    ['aguardando_segundo_fator', 'cadastra o aplicativo'],
    ['aguardando_senha', 'precisar de um link'],
    ['bloqueado', 'precisar de um link'],
  ] as const)('%s: diz o que volta a valer', (acesso, trecho) => {
    expect(textosDaReativacao({ nome: 'Bia', acesso }).pergunta).toContain(trecho);
  });
});

describe('link de acesso', () => {
  it('leva o token só no fragmento, e /definir-senha o lê de volta', () => {
    const token = `${'aB3_-'.repeat(8)}xyz`;
    expect(tokenLinkEquipeSchema.safeParse(token).success).toBe(true);
    const url = new URL(montarLink('https://master.exemplo.com', token));
    expect(url.origin + url.pathname + url.search).toBe('https://master.exemplo.com/definir-senha');
    expect(lerTokenDoLink(url.hash, 'token')).toBe(token);
  });
});

it('só o 409 é e-mail repetido', () => {
  const erro = (status: number) => new ErroApi('http', status, { message: 'x' });
  expect(emailRepetido(erro(409))).toBe(true);
  expect(emailRepetido(erro(400))).toBe(false);
  expect(emailRepetido(new Error('x'))).toBe(false);
});
