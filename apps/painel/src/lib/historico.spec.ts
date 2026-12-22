import { ACOES_HISTORICO_LOJA } from '@ecommerce/contratos';
import { describe, expect, it } from 'vitest';
import { linkDoRegistro, quemFez, textoDoRegistro } from './historico';

const ID = '6f2c1a9e-3b4d-4c8e-9a1f-7d2e5b8c0a11';
const ALTERACAO = 'acesso_assistido.alteracao';

describe('texto do registro', () => {
  it('toda ação do contrato tem um texto próprio', () => {
    for (const acao of ACOES_HISTORICO_LOJA.filter((a) => a !== ALTERACAO)) {
      expect(textoDoRegistro({ acao, alvo: null }), acao).not.toBe('Alteração na loja');
    }
  });

  it.each(['loja.semente', 'toString', ''])('ação desconhecida: %j', (acao) => {
    expect(textoDoRegistro({ acao, alvo: null })).toBe('Alteração na loja');
  });

  it.each([
    ['PATCH /painel/produtos/:id', 'Alteração em Produtos'],
    ['PUT /painel/estoque/:variacaoId', 'Alteração em Estoque'],
    ['PUT /painel/tema/rascunho', 'Alteração em Aparência'],
    ['PUT /painel/loja/contato', 'Alteração em Dados da loja'],
    ['POST /painel/pedidos/:id/cancelar', 'Alteração em Pedidos'],
    ['POST /painel/pedidos/:id/envio/opcoes', 'Consulta das opções de envio de um pedido'],
    ['POST /painel/pedidos/:id/envio/impressao', 'Impressão da etiqueta de um pedido'],
    ['POST /painel/novidade/:id', 'Alteração na loja'],
    [null, 'Alteração na loja'],
  ])('alteração da equipe em %j, sem mostrar a rota', (alvo, texto) => {
    expect(textoDoRegistro({ acao: ALTERACAO, alvo })).toBe(texto);
  });
});

describe('quem fez', () => {
  it('nome só para pessoas da loja', () => {
    expect(quemFez({ autor: 'lojista', autorNome: 'Ana' })).toBe('Ana');
    expect(quemFez({ autor: 'lojista', autorNome: null })).toBe('Pessoa sem acesso à loja hoje');
    expect(quemFez({ autor: 'equipe_suporte', autorNome: null })).toBe('Equipe de suporte');
    expect(quemFez({ autor: 'sistema', autorNome: null })).toBe('Sistema');
  });
});

describe('link do registro', () => {
  const link = (acao: string, alvo: string | null, dados: Record<string, unknown> = {}) =>
    linkDoRegistro({ acao, alvo, dados })?.href ?? null;

  it('pedido e produto, pelo alvo ou pelo id da rota', () => {
    expect(link('pedido.cancelado', `pedido:${ID}`)).toBe(`/pedidos/detalhe?id=${ID}`);
    expect(link('produto.arquivado', `produto:${ID}`)).toBe(`/produtos/editar?id=${ID}`);
    expect(link(ALTERACAO, 'POST /painel/pedidos/:id/cancelar', { recurso: ID })).toBe(
      `/pedidos/detalhe?id=${ID}`,
    );
    expect(link(ALTERACAO, 'PATCH /painel/produtos/:id', { recurso: ID })).toBe(
      `/produtos/editar?id=${ID}`,
    );
  });

  it.each([
    ['pagamento.estornado', `pagamento:${ID}`, {}],
    ['pedido.cancelado', 'pedido:1&x=2', {}],
    ['pedido.cancelado', null, {}],
    [ALTERACAO, 'POST /painel/produtos', {}],
    [ALTERACAO, 'PATCH /painel/variacoes/:id', { recurso: ID }],
    [ALTERACAO, 'PATCH /painel/produtos/:id', { recurso: '//fora.exemplo' }],
    [ALTERACAO, 'PATCH /painel/produtos/:id', { recurso: 7 }],
  ])('sem link: %s %j', (acao, alvo, dados) => {
    expect(link(acao, alvo, dados)).toBeNull();
  });
});
