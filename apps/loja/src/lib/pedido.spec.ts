import type { PedidoResposta } from '@ecommerce/contratos';
import { describe, expect, it } from 'vitest';
import { estadoPix, segundosAteAtualizar } from './pedido';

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
    ...mudancas,
  };
}

const comPix = (expiraEm = '2026-12-17T12:27:00.000Z', simulavel = false) =>
  pedido({
    pagamento: { status: 'pendente', pixCopiaCola: PIX, expiraEm, urlPagamento: null, simulavel },
  });

describe('estadoPix', () => {
  it('mostra o código no prazo do pagamento', () => {
    expect(estadoPix(comPix(), AGORA)).toEqual({
      tipo: 'codigo',
      codigo: PIX,
      prazo: '2026-12-17T12:27:00.000Z',
      simulavel: false,
    });
  });

  it('repassa simulavel da API (botão de teste só com o provedor falso)', () => {
    expect(estadoPix(comPix(undefined, true), AGORA)).toMatchObject({
      tipo: 'codigo',
      simulavel: true,
    });
  });

  it('nunca mostra o código depois do prazo', () => {
    expect(estadoPix(comPix('2026-12-17T12:09:59.000Z'), AGORA)).toEqual({ tipo: 'vencido' });
    expect(estadoPix(pedido({ expiraEm: '2026-12-17T12:00:00.000Z' }), AGORA)).toEqual({
      tipo: 'vencido',
    });
  });

  it('sem cobrança ou sem código ainda: gerando', () => {
    expect(estadoPix(pedido(), AGORA)).toEqual({ tipo: 'gerando' });
    expect(
      estadoPix(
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
      estadoPix(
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
    expect(estadoPix({ ...comPix(), status: 'pago' }, AGORA)).toEqual({ tipo: 'confirmado' });
    // Pago depois do prazo continua confirmado.
    expect(estadoPix({ ...comPix('2026-12-17T12:00:00.000Z'), status: 'pago' }, AGORA)).toEqual({
      tipo: 'confirmado',
    });
    for (const status of ['expirado', 'cancelado'] as const) {
      expect(estadoPix({ ...comPix(), status }, AGORA), status).toBeNull();
    }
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
