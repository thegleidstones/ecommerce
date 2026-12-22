import { equipePode, type PapelEquipe } from '@ecommerce/contratos';
import { describe, expect, it } from 'vitest';
import { ErroApi } from './api';
import {
  acoesDaLoja,
  campoDoConflito,
  formatarDocumento,
  type Pode,
  textoConvite,
  tipoDoErro,
} from './lojas';

const papel =
  (nome: PapelEquipe): Pode =>
  (permissao) =>
    equipePode(nome, permissao);
const CPF = '***.456.789-**';
const CNPJ = '11.222.333/0001-81';

describe('ações por papel', () => {
  it.each([
    ['administrador', { ativar: true, acessar: true, convidar: true, verDocumento: true }],
    ['financeiro', { ativar: false, acessar: false, convidar: false, verDocumento: true }],
    ['suporte', { ativar: false, acessar: true, convidar: false, verDocumento: false }],
    ['somente_leitura', { ativar: false, acessar: false, convidar: false, verDocumento: false }],
  ] as const)('%s', (nome, esperado) => {
    expect(acoesDaLoja({ status: 'pendente', documentoMascarado: CPF }, papel(nome))).toEqual({
      ...esperado,
      suspender: false,
      reativar: false,
    });
  });

  it.each([
    ['pendente', 'ativar'],
    ['ativa', 'suspender'],
    ['suspensa', 'reativar'],
  ] as const)('loja %s: o administrador só pode %s; os outros papéis, nada', (status, acao) => {
    const mudancas = (nome: PapelEquipe) => {
      const acoes = acoesDaLoja({ status, documentoMascarado: CPF }, papel(nome));
      return (['ativar', 'suspender', 'reativar'] as const).filter((a) => acoes[a]);
    };
    expect(mudancas('administrador')).toEqual([acao]);
    for (const nome of ['financeiro', 'suporte', 'somente_leitura'] as const) {
      expect(mudancas(nome)).toEqual([]);
    }
  });

  it.each(['pendente', 'ativa', 'suspensa'] as const)('acessa o painel da loja %s', (status) => {
    const loja = { status, documentoMascarado: CPF };
    expect(acoesDaLoja(loja, papel('suporte')).acessar).toBe(true);
    expect(acoesDaLoja(loja, papel('financeiro')).acessar).toBe(false);
  });

  it('só revela documento mascarado', () => {
    const pode = papel('administrador');
    expect(acoesDaLoja({ status: 'pendente', documentoMascarado: CNPJ }, pode).verDocumento).toBe(
      false,
    );
  });
});

describe('textos', () => {
  it('convite: diz até quando vale, sem afirmar que já saiu', () => {
    const texto = textoConvite({ expiraEm: '2026-12-25T15:00:00.000Z' });
    expect(texto).toContain('vai para o e-mail do dono');
    expect(texto).toContain('25/12/2026');
    expect(texto).toContain('12:00');
    expect(textoConvite(null)).toContain('já tinha login');
  });

  it('documento completo', () => {
    expect(formatarDocumento('12345678909')).toBe('123.456.789-09');
    expect(formatarDocumento('11222333000181')).toBe(CNPJ);
  });
});

describe('conflitos (409)', () => {
  const erro = (status: number, message: string) => new ErroApi('http', status, { message });

  it('cada um vai para o seu campo', () => {
    expect(campoDoConflito(erro(409, 'Este subdomínio já está em uso.'))).toBe('subdominio');
    expect(campoDoConflito(erro(409, 'Este e-mail tem um convite pendente em outra loja.'))).toBe(
      'dono.email',
    );
    expect(campoDoConflito(erro(409, 'Outro conflito.'))).toBeNull();
    expect(campoDoConflito(erro(400, 'Este subdomínio é inválido.'))).toBeNull();
  });

  it('409 do convite é aviso; o resto é erro', () => {
    expect(tipoDoErro(erro(409, 'O dono já definiu a senha.'))).toBe('alerta');
    expect(tipoDoErro(erro(403, 'Não pode.'))).toBe('erro');
  });
});
