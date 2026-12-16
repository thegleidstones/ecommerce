import { describe, expect, it } from 'vitest';
import { ContextoRequisicao, SemLojaNoContextoError } from './contexto.js';

describe('ContextoRequisicao', () => {
  const contexto = new ContextoRequisicao();
  const dados = { requestId: 'r1', tenantId: 'loja-a', ator: null, ip: null };

  it('sem contexto, exigir a loja lança erro', () => {
    expect(() => contexto.tenantIdObrigatorio()).toThrow(SemLojaNoContextoError);
  });

  it('contexto sem loja também lança erro', () => {
    contexto.executar({ ...dados, tenantId: null }, () => {
      expect(() => contexto.tenantIdObrigatorio()).toThrow(SemLojaNoContextoError);
    });
  });

  it('o contexto é imutável: a loja não pode ser trocada no meio do caminho', () => {
    contexto.executar(dados, () => {
      const atual = contexto.atual()!;
      expect(() => {
        (atual as { tenantId: string | null }).tenantId = 'loja-b';
      }).toThrow(TypeError);
      expect(contexto.tenantIdObrigatorio()).toBe('loja-a');
    });
  });
});
