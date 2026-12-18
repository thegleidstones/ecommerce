import { estadoContestacaoSchema } from '@ecommerce/contratos';
import { describe, expect, it } from 'vitest';
import { CLASSE_CONTESTACAO, ROTULO_CONTESTACAO, textoFaixaContestacoes } from './conciliacao';

describe('conciliação no painel', () => {
  it('todo estado da contestação tem rótulo e classe', () => {
    for (const estado of estadoContestacaoSchema.options) {
      expect(ROTULO_CONTESTACAO[estado]).toBeTruthy();
      expect(CLASSE_CONTESTACAO[estado]).toMatch(/^etiqueta /);
    }
    expect(CLASSE_CONTESTACAO.ganha).toContain('sucesso');
    expect(CLASSE_CONTESTACAO.aberta).toContain('alerta');
  });

  it('texto da faixa no singular e no plural', () => {
    expect(textoFaixaContestacoes(1, String)).toBe('1 pedido contestado pelo comprador.');
    expect(textoFaixaContestacoes(1200, () => '1.200')).toBe(
      '1.200 pedidos contestados pelo comprador.',
    );
  });
});
