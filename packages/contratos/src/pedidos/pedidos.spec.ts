import { describe, expect, it } from 'vitest';
import {
  checkoutConflitoSchema,
  checkoutEntradaSchema,
  cotacaoFreteRespostaSchema,
  opcaoFreteSchema,
} from './checkout.js';
import {
  metodosPagamentoIntegracaoSchema,
  VALIDADE_RESERVA_MIN,
  pagamentoPedidoSchema,
  pedidoRespostaSchema,
  simulacaoPagamentoConflitoSchema,
} from './pedidos.js';

const valido = {
  cliente: {
    email: ' Ana@Exemplo.com ',
    nome: 'Ana Souza',
    cpf: '529.982.247-25',
    telefone: '(11) 98765-4321',
  },
  endereco: {
    cep: '01310-100',
    logradouro: 'Av. Paulista',
    numero: '1000',
    bairro: 'Bela Vista',
    cidade: 'São Paulo',
    uf: 'SP',
  },
  metodoPagamento: 'pix',
  totalEsperadoCentavos: 7990,
};

describe('contrato do checkout', () => {
  it('normaliza e-mail, CPF, telefone e CEP', () => {
    const r = checkoutEntradaSchema.parse(valido);
    expect(r.cliente).toEqual({
      email: 'ana@exemplo.com',
      nome: 'Ana Souza',
      cpf: '52998224725',
      telefone: '11987654321',
    });
    expect(r.endereco.cep).toBe('01310100');
  });

  it('recusa CPF inválido, UF desconhecida e telefone sem DDD', () => {
    const com = (cliente: object, endereco: object = {}) =>
      checkoutEntradaSchema.safeParse({
        ...valido,
        cliente: { ...valido.cliente, ...cliente },
        endereco: { ...valido.endereco, ...endereco },
      }).success;
    expect(com({ cpf: '111.111.111-11' })).toBe(false);
    expect(com({}, { uf: 'XX' })).toBe(false);
    expect(com({ telefone: '98765-4321' })).toBe(false);
    expect(com({}, { cep: '0131010' })).toBe(false);
  });

  it('exige o total esperado, inteiro e não negativo', () => {
    for (const totalEsperadoCentavos of [undefined, -1, 10.5, '7990']) {
      expect(checkoutEntradaSchema.safeParse({ ...valido, totalEsperadoCentavos }).success).toBe(
        false,
      );
    }
  });

  it('verificação humana: opcional, texto de 1 a 2048 caracteres', () => {
    expect(checkoutEntradaSchema.safeParse(valido).success).toBe(true);
    const com = (verificacaoHumana: unknown) =>
      checkoutEntradaSchema.safeParse({ ...valido, verificacaoHumana }).success;
    expect(com('token-do-desafio')).toBe(true);
    expect(com('')).toBe(false);
    expect(com('x'.repeat(2049))).toBe(false);
    expect(com(123)).toBe(false);
  });

  it('conflito: cada motivo com os seus dados', () => {
    expect(checkoutConflitoSchema.safeParse({ motivo: 'carrinho_vazio' }).success).toBe(true);
    expect(checkoutConflitoSchema.safeParse({ motivo: 'sem_saldo' }).success).toBe(false);
    expect(checkoutConflitoSchema.safeParse({ motivo: 'total_alterado' }).success).toBe(false);
    expect(checkoutConflitoSchema.safeParse({ motivo: 'ja_finalizado' }).success).toBe(false);
    expect(
      checkoutConflitoSchema.safeParse({
        motivo: 'ja_finalizado',
        pedidoId: '0b9d6c7e-5f4a-4c3b-9a2d-1e0f9a8b7c6d',
      }).success,
    ).toBe(true);
    expect(checkoutConflitoSchema.safeParse({ motivo: 'metodo_indisponivel' }).success).toBe(true);
    for (const motivo of ['frete_indisponivel', 'frete_alterado', 'sem_entrega']) {
      expect(checkoutConflitoSchema.safeParse({ motivo }).success, motivo).toBe(true);
    }
  });

  it('opção de frete: opcional, texto de 1 a 64 caracteres', () => {
    const com = (opcaoFreteId: unknown) =>
      checkoutEntradaSchema.safeParse({ ...valido, opcaoFreteId }).success;
    expect(com('1')).toBe(true);
    expect(com('contingencia')).toBe(true);
    expect(com('x'.repeat(64))).toBe(true);
    expect(com('')).toBe(false);
    expect(com('x'.repeat(65))).toBe(false);
    expect(com(1)).toBe(false);
  });

  it('cotação: lista pode vir vazia; opção com transportadora ou null', () => {
    expect(cotacaoFreteRespostaSchema.safeParse({ opcoes: [] }).success).toBe(true);
    const opcao = {
      id: '1',
      nome: 'PAC',
      transportadora: 'Correios',
      prazoDias: 5,
      valorCentavos: 2000,
    };
    expect(opcaoFreteSchema.safeParse(opcao).success).toBe(true);
    expect(opcaoFreteSchema.safeParse({ ...opcao, transportadora: null }).success).toBe(true);
    expect(opcaoFreteSchema.safeParse({ ...opcao, transportadora: undefined }).success).toBe(false);
    expect(opcaoFreteSchema.safeParse({ ...opcao, id: 'x'.repeat(65) }).success).toBe(false);
  });

  it('não aceita preço, itens ou campos extras no corpo', () => {
    expect(checkoutEntradaSchema.safeParse({ ...valido, itens: [] }).success).toBe(false);
    expect(checkoutEntradaSchema.safeParse({ ...valido, totalCentavos: 1 }).success).toBe(false);
    expect(checkoutEntradaSchema.safeParse({ ...valido, metodoPagamento: 'boleto' }).success).toBe(
      false,
    );
  });
});

describe('contrato do pedido: pagamento', () => {
  const pedido = {
    id: '0b9d6c7e-5f4a-4c3b-9a2d-1e0f9a8b7c6d',
    numero: 1,
    status: 'aguardando_pagamento',
    metodoPagamento: 'pix',
    itens: [
      {
        variacaoId: '0b9d6c7e-5f4a-4c3b-9a2d-1e0f9a8b7c6e',
        produtoNome: 'Camiseta',
        variacaoDescricao: '',
        sku: null,
        precoUnitarioCentavos: 5000,
        quantidade: 1,
        totalCentavos: 5000,
      },
    ],
    subtotalCentavos: 5000,
    freteCentavos: 2000,
    totalCentavos: 7000,
    expiraEm: '2026-12-17T12:30:00.000Z',
    criadoEm: '2026-12-17T12:00:00.000Z',
    envio: null,
  };

  it('envio é obrigatório na resposta e só tem situação, transportadora e rastreios', () => {
    const com = (envio: unknown) =>
      pedidoRespostaSchema.safeParse({ ...pedido, pagamento: null, envio });
    expect(com(undefined).success).toBe(false);
    expect(com({ situacao: 'gerado', transportadora: null, rastreios: [] }).success).toBe(false);
    const lido = com({
      situacao: 'postado',
      transportadora: 'Correios',
      rastreios: [{ codigo: 'ME1BR', url: 'https://www.melhorrastreio.com.br/rastreio/ME1BR' }],
      protocolo: 'ORD-1',
    });
    expect(Object.keys(lido.data!.envio!).sort()).toEqual([
      'rastreios',
      'situacao',
      'transportadora',
    ]);
  });

  it('pagamento é obrigatório na resposta, nulo enquanto não há cobrança', () => {
    expect(pedidoRespostaSchema.safeParse(pedido).success).toBe(false);
    expect(pedidoRespostaSchema.safeParse({ ...pedido, pagamento: null }).success).toBe(true);
  });

  it('cobrança com Pix e prazo, ou ainda sem código', () => {
    const comPix = {
      status: 'pendente',
      pixCopiaCola: '00020126TESTE',
      expiraEm: '2026-12-17T12:30:00.000Z',
      urlPagamento: null,
      simulavel: true,
    };
    expect(pedidoRespostaSchema.safeParse({ ...pedido, pagamento: comPix }).success).toBe(true);
    expect(
      pagamentoPedidoSchema.safeParse({
        status: 'pendente',
        pixCopiaCola: null,
        expiraEm: null,
        urlPagamento: null,
        simulavel: false,
      }).success,
    ).toBe(true);
    expect(pagamentoPedidoSchema.safeParse({ ...comPix, status: 'pago' }).success).toBe(false);
  });

  it('código Pix: ASCII imprimível de até 512 caracteres', () => {
    const com = (pixCopiaCola: unknown) =>
      pagamentoPedidoSchema.safeParse({
        status: 'pendente',
        pixCopiaCola,
        expiraEm: null,
        urlPagamento: null,
        simulavel: false,
      }).success;
    expect(com('x'.repeat(512))).toBe(true);
    expect(com('x'.repeat(513))).toBe(false);
    expect(com('')).toBe(false);
    expect(com('linha\nquebrada')).toBe(false);
    expect(com('acentuação')).toBe(false);
  });

  it('não leva id externo nem outros campos', () => {
    const r = pagamentoPedidoSchema.parse({
      status: 'pendente',
      pixCopiaCola: null,
      expiraEm: null,
      urlPagamento: null,
      simulavel: false,
      idExterno: 'falso_123',
    });
    expect(r).not.toHaveProperty('idExterno');
  });

  it('urlPagamento: obrigatória, https de até 500 caracteres, ou null', () => {
    const com = (urlPagamento: unknown) =>
      pagamentoPedidoSchema.safeParse({
        status: 'pendente',
        pixCopiaCola: null,
        expiraEm: null,
        urlPagamento,
        simulavel: false,
      }).success;
    expect(com(null)).toBe(true);
    expect(com('https://www.asaas.com/i/123456')).toBe(true);
    expect(com(`https://www.asaas.com/i/${'a'.repeat(470)}`)).toBe(true);
    expect(com(`https://www.asaas.com/i/${'a'.repeat(480)}`)).toBe(false);
    expect(com('http://www.asaas.com/i/123456')).toBe(false);
    expect(com('javascript:alert(1)')).toBe(false);
    expect(com(undefined)).toBe(false);
  });

  it('formas de pagamento da integração: ao menos uma, sem repetir', () => {
    const valido = (metodos: unknown) =>
      metodosPagamentoIntegracaoSchema.safeParse(metodos).success;
    expect(valido(['pix'])).toBe(true);
    expect(valido(['pix', 'cartao'])).toBe(true);
    expect(valido([])).toBe(false);
    expect(valido(['pix', 'pix'])).toBe(false);
    expect(valido(['boleto'])).toBe(false);
  });

  it('reserva do cartão vale 30 min (página externa do provedor)', () => {
    expect(VALIDADE_RESERVA_MIN.cartao).toBe(30);
  });

  it('simulavel é obrigatório e booleano', () => {
    const base = { status: 'pendente', pixCopiaCola: null, expiraEm: null, urlPagamento: null };
    expect(pagamentoPedidoSchema.safeParse(base).success).toBe(false);
    expect(pagamentoPedidoSchema.safeParse({ ...base, simulavel: 'sim' }).success).toBe(false);
    expect(pagamentoPedidoSchema.safeParse({ ...base, simulavel: true }).success).toBe(true);
  });

  it('409 da simulação: só o motivo nao_simulavel', () => {
    expect(simulacaoPagamentoConflitoSchema.safeParse({ motivo: 'nao_simulavel' }).success).toBe(
      true,
    );
    expect(simulacaoPagamentoConflitoSchema.safeParse({ motivo: 'sem_saldo' }).success).toBe(false);
  });
});
