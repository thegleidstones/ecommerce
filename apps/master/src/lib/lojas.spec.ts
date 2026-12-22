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
    ['administrador', { ativar: true, convidar: true, verDocumento: true }],
    ['financeiro', { ativar: false, convidar: false, verDocumento: true }],
    ['suporte', { ativar: false, convidar: false, verDocumento: false }],
    ['somente_leitura', { ativar: false, convidar: false, verDocumento: false }],
  ] as const)('%s', (nome, esperado) => {
    expect(acoesDaLoja({ status: 'pendente', documentoMascarado: CPF }, papel(nome))).toEqual(
      esperado,
    );
  });

  it('só ativa loja pendente e só revela documento mascarado', () => {
    const pode = papel('administrador');
    for (const status of ['ativa', 'suspensa'] as const) {
      expect(acoesDaLoja({ status, documentoMascarado: CPF }, pode).ativar).toBe(false);
    }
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
