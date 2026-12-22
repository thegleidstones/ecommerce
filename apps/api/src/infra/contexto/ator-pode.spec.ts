import { describe, expect, it } from 'vitest';
import { atorPode } from './contexto.js';

describe('atorPode', () => {
  it('lojista pelo papel', () => {
    expect(atorPode({ tipo: 'lojista', id: '1', papel: 'dono' }, 'integracoes.gerir')).toBe(true);
    expect(atorPode({ tipo: 'lojista', id: '1', papel: 'operador' }, 'envios.gerir')).toBe(false);
  });

  it('equipe só com o acesso assistido, e nunca nos avisos pessoais', () => {
    const equipe = { tipo: 'equipe', id: '1', papel: 'suporte' } as const;
    expect(atorPode(equipe, 'estoque.ajustar')).toBe(false);
    expect(atorPode({ ...equipe, acessoAssistidoId: 'a' }, 'estoque.ajustar')).toBe(true);
    expect(atorPode({ ...equipe, acessoAssistidoId: 'a' }, 'avisos.receber')).toBe(false);
  });

  it('sistema, visitante e ninguém: nunca', () => {
    for (const ator of [
      { tipo: 'sistema', id: null } as const,
      { tipo: 'visitante', id: null } as const,
      null,
      undefined,
    ]) {
      expect(atorPode(ator, 'loja.ler')).toBe(false);
    }
  });
});
