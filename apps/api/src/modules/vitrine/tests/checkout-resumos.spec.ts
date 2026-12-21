import { describe, expect, it } from 'vitest';
import { FreteFixoFalso } from '../../frete/frete-fixo-falso.js';
import { criarResumosCheckout, jsonNormalizado } from '../checkout-resumos.js';

const chave = Buffer.alloc(32, 3);

describe('resumos do checkout', () => {
  it('normaliza a ordem das chaves, em qualquer nível', () => {
    expect(jsonNormalizado({ b: 1, a: { d: [2, { f: 3, e: 4 }], c: 'x' } })).toBe(
      '{"a":{"c":"x","d":[2,{"e":4,"f":3}]},"b":1}',
    );
  });

  it('o mesmo conteúdo dá o mesmo resumo; corpo, carrinho ou chave diferentes, outro', () => {
    const resumos = criarResumosCheckout(chave);
    const carrinho = resumos.carrinho('token-a');
    const corpo = resumos.corpo({ a: 1, b: 2 }, carrinho);
    expect(carrinho).toMatch(/^[0-9a-f]{64}$/);
    expect(corpo).toMatch(/^[0-9a-f]{64}$/);
    expect(resumos.corpo({ b: 2, a: 1 }, carrinho)).toBe(corpo);
    expect(resumos.corpo({ a: 1, b: 3 }, carrinho)).not.toBe(corpo);
    expect(resumos.corpo({ a: 1, b: 2 }, resumos.carrinho('token-b'))).not.toBe(corpo);
    expect(criarResumosCheckout(Buffer.alloc(32, 4)).carrinho('token-a')).not.toBe(carrinho);
  });
});

describe('frete fixo falso', () => {
  it('devolve o valor configurado', async () => {
    const frete = new FreteFixoFalso({ NODE_ENV: 'test', FRETE_FIXO_CENTAVOS: 1234 } as never);
    await expect(frete.cotar()).resolves.toMatchObject([{ id: 'fixo', valorCentavos: 1234 }]);
  });
});
