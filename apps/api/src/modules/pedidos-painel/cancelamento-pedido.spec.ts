import { describe, expect, it } from 'vitest';
import {
  impedimentoCancelamento,
  type PagamentoDoCancelamento,
  pagamentoDoPedido,
} from './cancelamento-pedido.js';

const APROVADO: PagamentoDoCancelamento = {
  status: 'aprovado',
  idExterno: 'cob_1',
  divergencia: null,
  contestacao: null,
};
const impedimento = (mudancas: Partial<Parameters<typeof impedimentoCancelamento>[0]>) =>
  impedimentoCancelamento({ statusPedido: 'pago', envio: null, pagamento: APROVADO, ...mudancas });

describe('pagamentoDoPedido', () => {
  it('ignora divergentes e tentativas encerradas; prefere o aprovado', () => {
    const divergente = { ...APROVADO, divergencia: 'valor' };
    const cancelado = { ...APROVADO, status: 'cancelado' };
    const estornado = { ...APROVADO, status: 'estornado' };
    expect(pagamentoDoPedido([divergente, cancelado])).toBeUndefined();
    expect(pagamentoDoPedido([divergente, estornado])).toBe(estornado);
    expect(pagamentoDoPedido([estornado, APROVADO])).toBe(APROVADO);
  });
});

describe('impedimentoCancelamento', () => {
  it('pago, sem envio e com o pagamento aprovado ou já estornado: nada impede', () => {
    expect(impedimento({})).toBeNull();
    expect(impedimento({ pagamento: { ...APROVADO, contestacao: 'ganha' } })).toBeNull();
    expect(
      impedimento({ pagamento: { ...APROVADO, status: 'estornado', contestacao: 'perdida' } }),
    ).toBeNull();
  });

  it('cada motivo de recusa', () => {
    for (const statusPedido of ['aguardando_pagamento', 'expirado', 'cancelado']) {
      expect(impedimento({ statusPedido, envio: 'ja_enviado' })).toBe('nao_pago');
    }
    expect(impedimento({ envio: 'etiqueta_ativa' })).toBe('etiqueta_ativa');
    expect(impedimento({ envio: 'ja_enviado' })).toBe('ja_enviado');
    expect(impedimento({ pagamento: { ...APROVADO, contestacao: 'aberta' } })).toBe(
      'contestacao_aberta',
    );
    expect(impedimento({ pagamento: undefined })).toBe('pagamento_indisponivel');
    expect(impedimento({ pagamento: { ...APROVADO, idExterno: null } })).toBe(
      'pagamento_indisponivel',
    );
  });
});
