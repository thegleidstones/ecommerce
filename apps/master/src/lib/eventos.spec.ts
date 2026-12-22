import { equipePode, papelEquipeSchema } from '@ecommerce/contratos';
import { describe, expect, it } from 'vitest';
import { nomeDoEvento, paginaValida, podeSelecionar, resumoDaAcao, textoDoMotivo } from './eventos';

const resposta = (feitos: number, ignorados = 0, naoProcessados = 0) => ({
  feitos,
  ignorados,
  naoProcessados,
});

describe('permissões', () => {
  it('menu e tela para administrador e suporte; descarte só para o administrador', () => {
    const comPermissao = (permissao: 'eventos.reenviar' | 'eventos.descartar') =>
      papelEquipeSchema.options.filter((papel) => equipePode(papel, permissao));
    expect(comPermissao('eventos.reenviar')).toEqual(['administrador', 'suporte']);
    expect(comPermissao('eventos.descartar')).toEqual(['administrador']);
  });

  it('evento malformado só é selecionável por quem descarta', () => {
    expect(podeSelecionar({ reenviavel: false }, false)).toBe(false);
    expect(podeSelecionar({ reenviavel: false }, true)).toBe(true);
    expect(podeSelecionar({ reenviavel: true }, false)).toBe(true);
  });
});

describe('nomes', () => {
  it('conhecidos ficam legíveis; os outros aparecem com o próprio código', () => {
    expect(nomeDoEvento('pedido.criado')).toBe('Pedido criado');
    expect(nomeDoEvento('nota.autorizada')).toBe('nota.autorizada');
    expect(nomeDoEvento('constructor')).toBe('constructor');
    expect(textoDoMotivo('provedor_pagamento:sem_integracao')).toBe(
      'Loja sem integração de pagamento ativa',
    );
    expect(textoDoMotivo('desconhecido')).toBe('Motivo desconhecido');
    expect(textoDoMotivo('erro:Error:ECONNREFUSED')).toBe('erro:Error:ECONNREFUSED');
  });
});

describe('página depois da ação', () => {
  const evento = { id: 'a' } as never;
  it.each([
    [{ itens: [evento], total: 21, pagina: 2 }, 2],
    [{ itens: [], total: 20, pagina: 2 }, 1],
    [{ itens: [], total: 45, pagina: 9 }, 3],
    [{ itens: [], total: 0, pagina: 1 }, 1],
    [{ itens: [], total: 0, pagina: 3 }, 1],
  ])('%j → %i', (lista, pagina) => {
    expect(paginaValida({ ...lista, porPagina: 20 })).toBe(pagina);
  });
});

describe('resumo da ação', () => {
  it('reenvio: avisa que a falha pode voltar à lista', () => {
    expect(resumoDaAcao('reenviar', resposta(1))).toEqual({
      tipo: 'sucesso',
      texto: '1 evento voltou à fila. O que falhar de novo volta a esta lista em alguns minutos.',
    });
    expect(resumoDaAcao('reenviar', resposta(3)).texto).toMatch(/^3 eventos voltaram à fila\./);
  });

  it('descarte, em parte sem efeito', () => {
    expect(resumoDaAcao('descartar', resposta(2, 1))).toEqual({
      tipo: 'alerta',
      texto: '2 eventos descartados. Sem efeito em 1 evento: já não estava na lista.',
    });
  });

  it('fila fora do ar: erro, com o que falta', () => {
    expect(resumoDaAcao('reenviar', resposta(0, 0, 4))).toEqual({
      tipo: 'erro',
      texto: 'A fila falhou antes de terminar: faltam 4 eventos. Tente de novo.',
    });
  });
});
