import { describe, expect, it } from 'vitest';
import {
  campoDoErro,
  estadoInicial,
  idOpcaoFreteValido,
  interpretarCheckout,
  opcaoMarcada,
} from './checkout';

const PEDIDO_ID = '7d3c5a8e-1b2f-4c6d-9e0a-1f2b3c4d5e6f';
const VARIACAO_ID = '0b8f6c1e-3c1a-4c7e-9a52-1f0e2d3c4b5a';

const pedido = {
  id: PEDIDO_ID,
  numero: 1,
  status: 'aguardando_pagamento',
  metodoPagamento: 'pix',
  itens: [
    {
      variacaoId: VARIACAO_ID,
      produtoNome: 'Calça',
      variacaoDescricao: 'M',
      sku: null,
      precoUnitarioCentavos: 5000,
      quantidade: 1,
      totalCentavos: 5000,
    },
  ],
  subtotalCentavos: 5000,
  freteCentavos: 2000,
  totalCentavos: 7000,
  expiraEm: '2026-12-16T12:30:00.000Z',
  criadoEm: '2026-12-16T12:00:00.000Z',
  pagamento: null,
  envio: null,
};

describe('interpretarCheckout: resposta da API → o que a página faz', () => {
  it('201 e 200 (repetição) levam ao pedido', () => {
    expect(interpretarCheckout(201, pedido)).toEqual({ tipo: 'pedido', pedidoId: PEDIDO_ID });
    expect(interpretarCheckout(200, pedido)).toEqual({ tipo: 'pedido', pedidoId: PEDIDO_ID });
  });

  it('sucesso com corpo fora do contrato nunca redireciona', () => {
    expect(interpretarCheckout(201, { id: 'x' })).toMatchObject({ tipo: 'aviso', aviso: 'falha' });
  });

  it('409 ja_finalizado leva ao pedido existente', () => {
    expect(interpretarCheckout(409, { motivo: 'ja_finalizado', pedidoId: PEDIDO_ID })).toEqual({
      tipo: 'pedido',
      pedidoId: PEDIDO_ID,
    });
  });

  it('409 total_alterado mostra o novo total, com a mesma chave', () => {
    expect(interpretarCheckout(409, { motivo: 'total_alterado', totalCentavos: 9000 })).toEqual({
      tipo: 'aviso',
      aviso: 'total_alterado',
      novaChave: false,
      totalCentavos: 9000,
    });
  });

  it('409 sem_saldo volta ao carrinho com aviso; carrinho_vazio, sem aviso', () => {
    expect(interpretarCheckout(409, { motivo: 'sem_saldo', variacaoIds: [VARIACAO_ID] })).toEqual({
      tipo: 'carrinho',
      erro: 'sem_saldo',
    });
    expect(interpretarCheckout(409, { motivo: 'carrinho_vazio' })).toEqual({
      tipo: 'carrinho',
      erro: null,
    });
  });

  it('409 em_andamento pede para aguardar, com a mesma chave', () => {
    expect(interpretarCheckout(409, { motivo: 'em_andamento' })).toEqual({
      tipo: 'aviso',
      aviso: 'em_andamento',
      novaChave: false,
    });
  });

  it('409 metodo_indisponivel pede para escolher outra forma, com a mesma chave', () => {
    expect(interpretarCheckout(409, { motivo: 'metodo_indisponivel' })).toEqual({
      tipo: 'aviso',
      aviso: 'metodo_indisponivel',
      novaChave: false,
    });
  });

  it('409 frete_indisponivel (loja sem frete ativo) mostra o aviso, com a mesma chave', () => {
    expect(interpretarCheckout(409, { motivo: 'frete_indisponivel' })).toEqual({
      tipo: 'aviso',
      aviso: 'frete_indisponivel',
      novaChave: false,
    });
  });

  it('409 pagamento_indisponivel (loja sem integração ativa) mostra o aviso, com a mesma chave', () => {
    expect(interpretarCheckout(409, { motivo: 'pagamento_indisponivel' })).toEqual({
      tipo: 'aviso',
      aviso: 'pagamento_indisponivel',
      novaChave: false,
    });
  });

  it('409 fora do contrato vira aviso de falha', () => {
    expect(interpretarCheckout(409, { motivo: 'outro' })).toMatchObject({ aviso: 'falha' });
    expect(interpretarCheckout(409, { motivo: 'ja_finalizado', pedidoId: '../x' })).toMatchObject({
      tipo: 'aviso',
    });
  });

  it('429 mostra o limite; 422 gera nova chave', () => {
    expect(interpretarCheckout(429, null)).toEqual({
      tipo: 'aviso',
      aviso: 'limite',
      novaChave: false,
    });
    expect(interpretarCheckout(422, {})).toEqual({
      tipo: 'aviso',
      aviso: 'chave_usada',
      novaChave: true,
    });
  });

  it('400: verificação humana recusada ou dados inválidos', () => {
    expect(interpretarCheckout(400, { motivo: 'verificacao_humana' })).toMatchObject({
      aviso: 'verificacao',
    });
    expect(interpretarCheckout(400, { message: 'x' })).toMatchObject({ aviso: 'invalido' });
    expect(interpretarCheckout(400, null)).toMatchObject({ aviso: 'invalido' });
  });

  it('503 da verificação (Cloudflare fora do ar): pede nova tentativa com a mesma chave', () => {
    expect(interpretarCheckout(503, { motivo: 'verificacao_indisponivel' })).toEqual({
      tipo: 'aviso',
      aviso: 'falha',
      novaChave: false,
    });
  });

  it('5xx e outros: falha, mantendo a chave (repetir é seguro)', () => {
    for (const status of [500, 502, 503, 404, 401]) {
      expect(interpretarCheckout(status, null)).toEqual({
        tipo: 'aviso',
        aviso: 'falha',
        novaChave: false,
      });
    }
  });
});

describe('estado do formulário', () => {
  it('começa vazio, com a primeira forma aceita e a chave e o total do servidor', () => {
    const estado = estadoInicial(PEDIDO_ID, 7000, ['pix', 'cartao']);
    expect(estado).toMatchObject({ chave: PEDIDO_ID, totalCentavos: 7000, aviso: null });
    expect(estado.valores.metodoPagamento).toBe('pix');
    expect(estado.valores.email).toBe('');
  });

  it('loja só com cartão começa com cartão; sem forma nenhuma, nada marcado', () => {
    expect(estadoInicial(PEDIDO_ID, 7000, ['cartao']).valores.metodoPagamento).toBe('cartao');
    expect(estadoInicial(PEDIDO_ID, 7000, []).valores.metodoPagamento).toBe('');
  });

  it('erro do Zod vira o campo do formulário pelo fim do caminho', () => {
    expect(campoDoErro(['cliente', 'cpf'])).toBe('cpf');
    expect(campoDoErro(['endereco', 'uf'])).toBe('uf');
    expect(campoDoErro(['totalEsperadoCentavos'])).toBeNull();
    expect(campoDoErro([])).toBeNull();
  });
});

describe('frete no checkout (fatia 8c)', () => {
  it('frete_alterado pede nova escolha com outra chave; sem_entrega avisa; 503 de frete mantém a chave', () => {
    expect(interpretarCheckout(409, { motivo: 'frete_alterado' })).toEqual({
      tipo: 'aviso',
      aviso: 'frete_alterado',
      novaChave: true,
    });
    expect(interpretarCheckout(409, { motivo: 'sem_entrega' })).toEqual({
      tipo: 'aviso',
      aviso: 'sem_entrega',
      novaChave: false,
    });
    expect(interpretarCheckout(503, { motivo: 'frete_indisponivel' })).toEqual({
      tipo: 'aviso',
      aviso: 'frete_fora_do_ar',
      novaChave: false,
    });
    expect(interpretarCheckout(503, {})).toMatchObject({ aviso: 'falha', novaChave: false });
  });

  it('id da escolha: letras, números, _ e -, até 64', () => {
    expect(idOpcaoFreteValido('1')).toBe('1');
    expect(idOpcaoFreteValido('contingencia')).toBe('contingencia');
    expect(idOpcaoFreteValido('x'.repeat(64))).toBe('x'.repeat(64));
    for (const ruim of ['', 'x'.repeat(65), 'a b', 'a;b', '../x', undefined, 1]) {
      expect(idOpcaoFreteValido(ruim)).toBeNull();
    }
  });

  it('marca a escolhida se ainda estiver na cotação; senão a primeira', () => {
    const opcoes = [{ id: '3' }, { id: '1' }];
    expect(opcaoMarcada(opcoes, '1')).toEqual({ id: '1' });
    expect(opcaoMarcada(opcoes, '9')).toEqual({ id: '3' });
    expect(opcaoMarcada(opcoes, null)).toEqual({ id: '3' });
    expect(opcaoMarcada([], '1')).toBeNull();
  });
});
