import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  ChaveAuditoriaNaoPermitidaError,
  ValorAuditoriaNaoPermitidoError,
  validarDadosAuditoria,
} from './auditoria.js';

describe('dados da auditoria', () => {
  it('aceita só chaves da lista permitida', () => {
    expect(validarDadosAuditoria({ campos: ['nome'], status_novo: 'ativa' })).toEqual({
      campos: ['nome'],
      status_novo: 'ativa',
    });
  });

  it.each(['email', 'documento', 'busca', 'senha'])('recusa a chave %s', (chave) => {
    expect(() => validarDadosAuditoria({ [chave]: 'x' })).toThrow(ChaveAuditoriaNaoPermitidaError);
  });

  it('aceita identificadores, ids, números, booleanos e nulo', () => {
    const dados = {
      motivo: 'sem_permissao',
      evento_id: randomUUID(),
      total: 3,
      busca_tipo: null,
      campos: ['nome', 'subdominio'],
    };
    expect(validarDadosAuditoria(dados)).toEqual(dados);
  });

  it.each([
    ['e-mail', 'maria@exemplo.com'],
    ['CPF', '123.456.789-09'],
    ['texto livre', 'cliente pediu cancelamento'],
    ['texto longo', `a${'b'.repeat(64)}`],
    ['maiúsculas', 'Maria'],
  ])('recusa %s como valor', (_rotulo, valor) => {
    expect(() => validarDadosAuditoria({ motivo: valor })).toThrow(ValorAuditoriaNaoPermitidoError);
  });

  it('recusa listas com dado pessoal ou grandes demais e números não finitos', () => {
    expect(() => validarDadosAuditoria({ campos: ['nome', 'ana@x.com'] })).toThrow(
      ValorAuditoriaNaoPermitidoError,
    );
    expect(() => validarDadosAuditoria({ campos: Array(51).fill('nome') })).toThrow(
      ValorAuditoriaNaoPermitidoError,
    );
    expect(() => validarDadosAuditoria({ total: Number.NaN })).toThrow(
      ValorAuditoriaNaoPermitidoError,
    );
  });

  it('a mensagem de erro não traz o valor recusado', () => {
    expect(() => validarDadosAuditoria({ motivo: 'maria@exemplo.com' })).toThrow(
      /^Valor não permitido nos dados da auditoria: motivo$/,
    );
  });
});
