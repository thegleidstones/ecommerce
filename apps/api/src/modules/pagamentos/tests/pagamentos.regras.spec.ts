import { describe, expect, it } from 'vitest';
import { chaveCobranca, uuidV5 } from '../chave-cobranca.js';
import { cobrancaFalsaDaChave, PREFIXO_PIX_FALSO } from '../provedor-pagamento-falso.js';
import { conferirCobrancaCriada, FOLGA_COBRANCA_MS } from '../cobranca-pedido.consumidor.js';
import { ErroProvedorPagamento } from '../provedor-pagamento.js';

const LOJA_A = '0a000000-0000-4000-8000-00000000000a';
const LOJA_B = '0b000000-0000-4000-8000-00000000000b';
const PEDIDO = '0c000000-0000-4000-8000-00000000000c';

describe('uuidV5', () => {
  it('confere com o vetor conhecido (namespace DNS, www.example.com)', () => {
    expect(uuidV5('6ba7b810-9dad-11d1-80b4-00c04fd430c8', 'www.example.com')).toBe(
      '2ed6657d-e927-568b-95e1-2665a8aea6a2',
    );
  });

  it('recusa namespace que não é UUID', () => {
    expect(() => uuidV5('pedido-1', 'cobranca-1')).toThrow();
  });
});

describe('chaveCobranca', () => {
  it('é a mesma para o mesmo pedido e tentativa, e muda com a tentativa ou o pedido', () => {
    expect(chaveCobranca(PEDIDO)).toBe(chaveCobranca(PEDIDO, 1));
    expect(chaveCobranca(PEDIDO, 2)).not.toBe(chaveCobranca(PEDIDO));
    expect(chaveCobranca(LOJA_A)).not.toBe(chaveCobranca(PEDIDO));
    expect(chaveCobranca(PEDIDO)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-/,
    );
  });
});

describe('provedor falso: cobrança derivada da chave', () => {
  it('a mesma chave dá a mesma cobrança', () => {
    const chave = chaveCobranca(PEDIDO);
    expect(cobrancaFalsaDaChave(LOJA_A, chave, 7000)).toEqual(
      cobrancaFalsaDaChave(LOJA_A, chave, 7000),
    );
  });

  it('outra chave ou outra loja dá outra cobrança', () => {
    const chave = chaveCobranca(PEDIDO);
    const a = cobrancaFalsaDaChave(LOJA_A, chave, 7000);
    expect(cobrancaFalsaDaChave(LOJA_A, chaveCobranca(PEDIDO, 2), 7000).idExterno).not.toBe(
      a.idExterno,
    );
    expect(cobrancaFalsaDaChave(LOJA_B, chave, 7000).idExterno).not.toBe(a.idExterno);
  });

  it('o código Pix é claramente de teste e não traz a loja', () => {
    const { idExterno, pixCopiaCola } = cobrancaFalsaDaChave(LOJA_A, chaveCobranca(PEDIDO), 7000);
    expect(idExterno).toMatch(/^falso_[0-9a-f-]{36}$/);
    expect(pixCopiaCola.startsWith(PREFIXO_PIX_FALSO)).toBe(true);
    expect(pixCopiaCola).not.toContain(LOJA_A);
  });
});

describe('conferirCobrancaCriada (etapa 5, fatia 4a)', () => {
  const base = { idExterno: 'pay_1', status: 'pendente' as const };
  const BR_CODE_FALSO = `${PREFIXO_PIX_FALSO}.falso_x.7000`;
  const codigo = (fn: () => void) => {
    try {
      fn();
      return null;
    } catch (erro) {
      expect(erro).toBeInstanceOf(ErroProvedorPagamento);
      expect((erro as ErroProvedorPagamento).repetivel).toBe(false);
      return (erro as ErroProvedorPagamento).codigo;
    }
  };

  it('Pix: código no formato e sem página; no provedor real, BR Code válido', () => {
    const pix = { ...base, pixCopiaCola: BR_CODE_FALSO, urlPagamento: null };
    expect(codigo(() => conferirCobrancaCriada('pix', 'falso', pix))).toBeNull();
    expect(codigo(() => conferirCobrancaCriada('pix', 'asaas', pix))).toBe('pix_invalido');
    expect(
      codigo(() =>
        conferirCobrancaCriada('pix', 'falso', {
          ...pix,
          urlPagamento: 'https://www.asaas.com/i/1',
        }),
      ),
    ).toBe('pix_invalido');
    expect(
      codigo(() => conferirCobrancaCriada('pix', 'falso', { ...pix, pixCopiaCola: null })),
    ).toBe('pix_invalido');
  });

  it('cartão: sem código; página https no provedor real; o falso fica sem página', () => {
    const cartao = { ...base, pixCopiaCola: null, urlPagamento: 'https://www.asaas.com/i/1' };
    expect(codigo(() => conferirCobrancaCriada('cartao', 'asaas', cartao))).toBeNull();
    expect(
      codigo(() => conferirCobrancaCriada('cartao', 'falso', { ...cartao, urlPagamento: null })),
    ).toBeNull();
    expect(
      codigo(() => conferirCobrancaCriada('cartao', 'asaas', { ...cartao, urlPagamento: null })),
    ).toBe('fatura_invalida');
    expect(
      codigo(() =>
        conferirCobrancaCriada('cartao', 'asaas', {
          ...cartao,
          urlPagamento: 'http://www.asaas.com/i/1',
        }),
      ),
    ).toBe('fatura_invalida');
    expect(
      codigo(() =>
        conferirCobrancaCriada('cartao', 'asaas', { ...cartao, pixCopiaCola: BR_CODE_FALSO }),
      ),
    ).toBe('fatura_invalida');
  });

  it('folga da cobrança: Pix 3 min antes da reserva; cartão nenhuma (a expiração cancela)', () => {
    expect(FOLGA_COBRANCA_MS).toEqual({ pix: 3 * 60_000, cartao: 0 });
  });
});
