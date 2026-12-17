import { createHmac } from 'node:crypto';
import { subchave } from '../../infra/auth/subchave.js';

/** JSON com as chaves em ordem: o mesmo conteúdo dá sempre o mesmo texto. */
export function jsonNormalizado(valor: unknown): string {
  return JSON.stringify(valor, (_chave, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v,
  );
}

const hmac = (chave: Buffer, texto: string) =>
  createHmac('sha256', chave).update(texto).digest('hex');

/**
 * Resumos gravados no pedido, com chaves do servidor: um SHA-256 puro de um corpo com CPF e e-mail
 * permitiria testar palpites a partir de um dump do banco.
 */
export function criarResumosCheckout(chaveBase: Buffer) {
  const chaveCorpo = subchave(chaveBase, 'checkout-corpo');
  const chaveCarrinho = subchave(chaveBase, 'checkout-carrinho');
  return {
    carrinho: (token: string) => hmac(chaveCarrinho, token),
    /** Inclui o carrinho: a mesma chave de idempotência em outro carrinho também dá 422. */
    corpo: (entrada: unknown, carrinhoResumo: string) =>
      hmac(chaveCorpo, jsonNormalizado({ entrada, carrinhoResumo })),
  };
}
