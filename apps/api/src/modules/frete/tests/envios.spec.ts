import type { EstadoEtiqueta } from '@ecommerce/contratos';
import { describe, expect, it } from 'vitest';
import { codigosDaSituacao, estadoPelasEtiquetas, estadoPelaSituacao } from '../envios.js';
import type { SituacaoEtiqueta } from '../provedor-frete.js';

const situacao = (extra: Partial<SituacaoEtiqueta> = {}): SituacaoEtiqueta => ({
  pago: false,
  gerado: false,
  cancelado: false,
  postado: false,
  entregue: false,
  naoEntregue: false,
  rastreio: null,
  protocolo: null,
  ...extra,
});
const gerada = situacao({ pago: true, gerado: true });
const postada = situacao({ ...gerada, postado: true });
const naoEntregue = situacao({ ...postada, naoEntregue: true });
const entregue = situacao({ ...postada, entregue: true });
const cancelada = situacao({ cancelado: true });

describe('estadoPelaSituacao', () => {
  it('avança com o que o provedor diz', () => {
    const casos: [EstadoEtiqueta, SituacaoEtiqueta, EstadoEtiqueta][] = [
      ['no_carrinho', situacao(), 'no_carrinho'],
      ['no_carrinho', situacao({ pago: true }), 'comprada'],
      ['comprada', gerada, 'gerada'],
      ['gerada', postada, 'postada'],
      ['postada', naoEntregue, 'nao_entregue'],
      ['nao_entregue', entregue, 'entregue'],
      ['gerada', entregue, 'entregue'],
      ['gerada', cancelada, 'cancelada'],
    ];
    for (const [atual, vista, novo] of casos) {
      expect(estadoPelaSituacao(atual, vista), `${atual} → ${novo}`).toBe(novo);
    }
  });

  it('nunca regride; a postada ignora o cancelamento e a cancelada é final', () => {
    expect(estadoPelaSituacao('entregue', naoEntregue)).toBe('entregue');
    expect(estadoPelaSituacao('nao_entregue', postada)).toBe('nao_entregue');
    expect(estadoPelaSituacao('postada', gerada)).toBe('postada');
    expect(estadoPelaSituacao('gerada', situacao())).toBe('gerada');
    for (const atual of ['postada', 'nao_entregue', 'entregue'] as const) {
      expect(estadoPelaSituacao(atual, cancelada)).toBe(atual);
    }
    // Postada e cancelada na mesma resposta: já está com a transportadora.
    expect(estadoPelaSituacao('gerada', { ...postada, cancelado: true })).toBe('postada');
    expect(estadoPelaSituacao('cancelada', entregue)).toBe('cancelada');
  });

  it('códigos: só os que vieram (nunca apaga um gravado)', () => {
    expect(codigosDaSituacao(gerada)).toEqual({});
    expect(codigosDaSituacao(situacao({ rastreio: 'ME1BR' }))).toEqual({ rastreio: 'ME1BR' });
  });
});

describe('estadoPelasEtiquetas', () => {
  it('decide pelas etiquetas não canceladas', () => {
    const casos: [EstadoEtiqueta[], string][] = [
      [['cancelada', 'cancelada'], 'cancelado'],
      [['pendente', 'no_carrinho'], 'cancelado'],
      [['gerada', 'gerada'], 'gerado'],
      [['gerada', 'cancelada'], 'gerado'],
      [['comprada', 'gerada'], 'comprado'],
      [['gerada', 'no_carrinho'], 'falhou'],
      // Falta comprar um volume: o lojista ainda tem de agir, mesmo com o outro postado.
      [['postada', 'no_carrinho'], 'falhou'],
      [['postada', 'gerada'], 'postado'],
      [['entregue', 'postada'], 'postado'],
      [['entregue', 'nao_entregue'], 'nao_entregue'],
      [['entregue', 'entregue'], 'entregue'],
      [['entregue', 'cancelada'], 'entregue'],
    ];
    for (const [estados, esperado] of casos) {
      expect(estadoPelasEtiquetas(estados), estados.join()).toBe(esperado);
    }
  });
});
