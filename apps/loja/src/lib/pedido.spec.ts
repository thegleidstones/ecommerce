import type { PedidoResposta } from '@ecommerce/contratos';
import { describe, expect, it } from 'vitest';
import { entregaDoPedido, estadoPagamento, segundosAteAtualizar } from './pedido';

const AGORA = Date.parse('2026-12-17T12:10:00.000Z');
const PIX = 'PIX-DE-TESTE-NAO-PAGAR.falso_x.7000';

function pedido(mudancas: Partial<PedidoResposta> = {}): PedidoResposta {
  return {
    id: '7d3c5a8e-1b2f-4c6d-9e0a-1f2b3c4d5e6f',
    numero: 1,
    status: 'aguardando_pagamento',
    metodoPagamento: 'pix',
    itens: [
      {
        variacaoId: '0b8f6c1e-3c1a-4c7e-9a52-1f0e2d3c4b5a',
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
    expiraEm: '2026-12-17T12:30:00.000Z',
    criadoEm: '2026-12-17T12:00:00.000Z',
    pagamento: null,
    envio: null,
    ...mudancas,
  };
}

const comPix = (expiraEm = '2026-12-17T12:27:00.000Z', simulavel = false) =>
  pedido({
    pagamento: { status: 'pendente', pixCopiaCola: PIX, expiraEm, urlPagamento: null, simulavel },
  });

describe('estadoPagamento', () => {
  it('mostra o código no prazo do pagamento', () => {
    expect(estadoPagamento(comPix(), AGORA)).toEqual({
      tipo: 'codigo',
      codigo: PIX,
      prazo: '2026-12-17T12:27:00.000Z',
      simulavel: false,
    });
  });

  it('repassa simulavel da API (botão de teste só com o provedor falso)', () => {
    expect(estadoPagamento(comPix(undefined, true), AGORA)).toMatchObject({
      tipo: 'codigo',
      simulavel: true,
    });
  });

  it('nunca mostra o código depois do prazo', () => {
    expect(estadoPagamento(comPix('2026-12-17T12:09:59.000Z'), AGORA)).toEqual({ tipo: 'vencido' });
    expect(estadoPagamento(pedido({ expiraEm: '2026-12-17T12:00:00.000Z' }), AGORA)).toEqual({
      tipo: 'vencido',
    });
  });

  it('sem cobrança ou sem código ainda: gerando', () => {
    expect(estadoPagamento(pedido(), AGORA)).toEqual({ tipo: 'gerando' });
    expect(
      estadoPagamento(
        pedido({
          pagamento: {
            status: 'pendente',
            pixCopiaCola: null,
            expiraEm: null,
            urlPagamento: null,
            simulavel: false,
          },
        }),
        AGORA,
      ),
    ).toEqual({ tipo: 'gerando' });
  });

  it('cobrança cancelada: falhou; pedido pago: confirmado; encerrado: nada', () => {
    expect(
      estadoPagamento(
        pedido({
          pagamento: {
            status: 'cancelado',
            pixCopiaCola: null,
            expiraEm: null,
            urlPagamento: null,
            simulavel: false,
          },
        }),
        AGORA,
      ),
    ).toEqual({ tipo: 'falhou' });
    expect(estadoPagamento({ ...comPix(), status: 'pago' }, AGORA)).toEqual({ tipo: 'confirmado' });
    // Pago depois do prazo continua confirmado.
    expect(
      estadoPagamento({ ...comPix('2026-12-17T12:00:00.000Z'), status: 'pago' }, AGORA),
    ).toEqual({
      tipo: 'confirmado',
    });
    for (const status of ['expirado', 'cancelado'] as const) {
      expect(estadoPagamento({ ...comPix(), status }, AGORA), status).toBeNull();
    }
  });

  it('cancelado depois de pago: a devolver e depois valor devolvido', () => {
    const cancelado = (status: 'aprovado' | 'estornado') => {
      const base = comPix();
      return pedido({ status: 'cancelado', pagamento: { ...base.pagamento!, status } });
    };
    expect(estadoPagamento(cancelado('aprovado'), AGORA)).toEqual({ tipo: 'devolvendo' });
    expect(estadoPagamento(cancelado('estornado'), AGORA)).toEqual({ tipo: 'devolvido' });
    expect(segundosAteAtualizar(cancelado('aprovado'), AGORA)).toBeNull();
    expect(estadoPagamento(pedido({ status: 'cancelado' }), AGORA)).toBeNull();
    // Expirado com o dinheiro a devolver (tardio sem saldo): a página segue sem afirmar nada.
    expect(estadoPagamento({ ...cancelado('aprovado'), status: 'expirado' }, AGORA)).toBeNull();
  });
});

describe('segundosAteAtualizar', () => {
  it('5 s até o código, 15 s com o código, nada depois do prazo, da falha ou do fim', () => {
    expect(segundosAteAtualizar(pedido(), AGORA)).toBe(5);
    expect(segundosAteAtualizar(comPix(), AGORA)).toBe(15);
    expect(
      segundosAteAtualizar(pedido({ expiraEm: '2026-12-17T12:00:00.000Z' }), AGORA),
    ).toBeNull();
    expect(
      segundosAteAtualizar(
        pedido({
          pagamento: {
            status: 'cancelado',
            pixCopiaCola: null,
            expiraEm: null,
            urlPagamento: null,
            simulavel: false,
          },
        }),
        AGORA,
      ),
    ).toBeNull();
    expect(segundosAteAtualizar({ ...comPix(), status: 'pago' }, AGORA)).toBeNull();
  });
});

describe('entregaDoPedido', () => {
  const rastreio = (codigo: string) => ({
    codigo,
    url: `https://www.melhorrastreio.com.br/rastreio/${codigo}`,
  });

  it('nada até a postagem', () => {
    expect(entregaDoPedido(pedido({ status: 'pago' }))).toBeNull();
  });

  it('as três situações, com a transportadora e os códigos', () => {
    const rastreios = [rastreio('ME1BR'), rastreio('ME2BR')];
    const titulos = {
      postado: 'Postado',
      entregue: 'Entregue',
      nao_entregue: 'Não entregue: fale com a loja',
    } as const;
    for (const situacao of ['postado', 'entregue', 'nao_entregue'] as const) {
      expect(
        entregaDoPedido(pedido({ envio: { situacao, transportadora: 'Correios', rastreios } })),
      ).toEqual({
        titulo: titulos[situacao],
        transportadora: 'Correios',
        rastreios,
        aguardandoCodigo: false,
      });
    }
  });

  it('sem código: só o postado diz que ele ainda chega', () => {
    const semCodigo = (situacao: 'postado' | 'entregue') =>
      entregaDoPedido(pedido({ envio: { situacao, transportadora: null, rastreios: [] } }));
    expect(semCodigo('postado')).toMatchObject({ rastreios: [], aguardandoCodigo: true });
    expect(semCodigo('entregue')).toMatchObject({ aguardandoCodigo: false });
  });
});

const URL_FATURA = 'https://sandbox.asaas.com/i/abc123';

const comFatura = (
  urlPagamento: string | null,
  simulavel = false,
  expiraEm = '2026-12-17T12:27:00.000Z',
) =>
  pedido({
    metodoPagamento: 'cartao',
    pagamento: { status: 'pendente', pixCopiaCola: null, expiraEm, urlPagamento, simulavel },
  });

describe('estadoPagamento: cartão pela fatura hospedada', () => {
  it('com a URL do provedor: fatura com o link e o prazo', () => {
    expect(estadoPagamento(comFatura(URL_FATURA), AGORA)).toEqual({
      tipo: 'fatura',
      url: URL_FATURA,
      prazo: '2026-12-17T12:27:00.000Z',
      simulavel: false,
    });
  });

  it('provedor falso (sem URL, simulável): fatura só com o botão de teste', () => {
    expect(estadoPagamento(comFatura(null, true), AGORA)).toEqual({
      tipo: 'fatura',
      url: null,
      prazo: '2026-12-17T12:27:00.000Z',
      simulavel: true,
    });
  });

  it('sem URL e sem simulação: ainda gerando', () => {
    expect(estadoPagamento(comFatura(null), AGORA)).toEqual({ tipo: 'gerando' });
    expect(estadoPagamento(pedido({ metodoPagamento: 'cartao' }), AGORA)).toEqual({
      tipo: 'gerando',
    });
  });

  it('vencida nunca mostra o link; paga: confirmado', () => {
    expect(
      estadoPagamento(comFatura(URL_FATURA, false, '2026-12-17T12:09:00.000Z'), AGORA),
    ).toEqual({ tipo: 'vencido' });
    expect(estadoPagamento({ ...comFatura(URL_FATURA), status: 'pago' }, AGORA)).toEqual({
      tipo: 'confirmado',
    });
  });

  it('atualiza a cada 10 s com a fatura aberta', () => {
    expect(segundosAteAtualizar(comFatura(URL_FATURA), AGORA)).toBe(10);
    expect(segundosAteAtualizar(comFatura(null, true), AGORA)).toBe(10);
    expect(segundosAteAtualizar(pedido({ metodoPagamento: 'cartao' }), AGORA)).toBe(5);
  });
});
