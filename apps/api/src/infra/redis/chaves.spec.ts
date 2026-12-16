import { describe, expect, it } from 'vitest';
import { chaveRedisDaLoja, chaveRedisGlobal, type NamespaceGlobal } from './chaves.js';

// Item 4 da seção 5: chaves do Redis sempre com o prefixo da loja.
const LOJA = '0a000000-0000-4000-8000-00000000000a';

describe('chaveRedisDaLoja', () => {
  it('prefixa com tenant:{id}', () => {
    expect(chaveRedisDaLoja(LOJA, 'carrinho', '123')).toBe(`tenant:${LOJA}:carrinho:123`);
  });

  it.each(['', 'loja-a', '*'])('recusa loja inválida (%s)', (loja) => {
    expect(() => chaveRedisDaLoja(loja, 'x')).toThrow();
  });

  it('recusa partes vazias ou com ":" (não dá para escapar do prefixo)', () => {
    expect(() => chaveRedisDaLoja(LOJA)).toThrow();
    expect(() => chaveRedisDaLoja(LOJA, '')).toThrow();
    expect(() => chaveRedisDaLoja(LOJA, `x:tenant:outra`)).toThrow();
  });
});

describe('chaveRedisGlobal', () => {
  it('aceita só os namespaces da lista', () => {
    expect(chaveRedisGlobal('auth', 'sessao', 'abc')).toBe('auth:sessao:abc');
    expect(() => chaveRedisGlobal('tenant' as NamespaceGlobal, 'x')).toThrow();
  });

  it('recusa partes vazias ou com ":"', () => {
    expect(() => chaveRedisGlobal('auth')).toThrow();
    expect(() => chaveRedisGlobal('limite', 'a:b')).toThrow();
  });
});
