import { describe, expect, it } from 'vitest';
import { cachePrivado, gerarNonce, montarCsp, permiteDesafio } from './csp';

describe('CSP da vitrine', () => {
  it('gera nonce novo a cada chamada, com 16 bytes', () => {
    const a = gerarNonce();
    expect(a).not.toBe(gerarNonce());
    expect(Buffer.from(a, 'base64')).toHaveLength(16);
  });

  it('em produção: só nonce, sem inline nem eval, sem terceiros', () => {
    const csp = montarCsp({
      nonce: 'abc',
      origemImagens: 'https://img.exemplo.com',
      desenvolvimento: false,
      desafio: false,
    });
    expect(csp).toContain("script-src 'self' 'nonce-abc' 'strict-dynamic'");
    expect(csp).toContain("style-src 'self' 'nonce-abc'");
    expect(csp).toContain("img-src 'self' https://img.exemplo.com");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toContain('frame-src');
    expect(csp).not.toContain('cloudflare');
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
  });

  it('no checkout libera só o iframe do Turnstile, sem tocar nos scripts', () => {
    const opcoes = { nonce: 'abc', origemImagens: null, desenvolvimento: false };
    const sem = montarCsp({ ...opcoes, desafio: false }).split('; ');
    const com = montarCsp({ ...opcoes, desafio: true }).split('; ');
    expect(com.filter((diretiva) => !sem.includes(diretiva))).toEqual([
      'frame-src https://challenges.cloudflare.com',
    ]);
    for (const caminho of ['/checkout', '/checkout/']) expect(permiteDesafio(caminho)).toBe(true);
    for (const caminho of ['/', '/carrinho', '/pedido/abc', '/checkouts', '/p/checkout']) {
      expect(permiteDesafio(caminho)).toBe(false);
    }
  });

  it('carrinho, checkout e pedido ficam fora de cache compartilhado; o resto não', () => {
    for (const caminho of ['/carrinho', '/checkout', '/checkout/', '/pedido/abc', '/pedido']) {
      expect(cachePrivado(caminho)).toBe(true);
    }
    for (const caminho of ['/', '/p/checkout', '/c/pedido', '/checkouts', '/pedidos']) {
      expect(cachePrivado(caminho)).toBe(false);
    }
  });

  it('em desenvolvimento libera só o eval do React', () => {
    const csp = montarCsp({
      nonce: 'abc',
      origemImagens: null,
      desenvolvimento: true,
      desafio: false,
    });
    expect(csp).toContain("'unsafe-eval'");
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).toContain("img-src 'self';");
  });
});
