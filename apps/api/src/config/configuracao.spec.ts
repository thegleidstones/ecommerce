import { describe, expect, it } from 'vitest';
import { carregarConfiguracao } from './configuracao.js';

const BASE = {
  DATABASE_URL: 'postgres://app:x@banco:5432/ecommerce',
  REDIS_URL: 'redis://redis:6379',
};
const CHAVE_SEGREDOS_EXEMPLO = 'v1:ZGVzZW52b2x2aW1lbnRvLXNvbWVudGUtMzItYnl0ZXM=';
const CHAVE_HMAC_EXEMPLO = 'ZGVzZW52b2x2aW1lbnRvLWhtYWMtc29tZW50ZS0zMmI=';

describe('carregarConfiguracao: chaves de exemplo', () => {
  it('recusa as chaves dos exemplos em produção, sem mostrar o valor', () => {
    expect(() =>
      carregarConfiguracao({
        ...BASE,
        NODE_ENV: 'production',
        CHAVE_SEGREDOS: CHAVE_SEGREDOS_EXEMPLO,
        CHAVE_HMAC: CHAVE_HMAC_EXEMPLO,
      }),
    ).toThrow(/CHAVE_SEGREDOS: chave de exemplo em produção; CHAVE_HMAC/);
    try {
      carregarConfiguracao({ ...BASE, NODE_ENV: 'production', CHAVE_HMAC: CHAVE_HMAC_EXEMPLO });
    } catch (erro) {
      expect((erro as Error).message).not.toContain(CHAVE_HMAC_EXEMPLO);
    }
  });

  it('aceita as chaves dos exemplos em desenvolvimento', () => {
    const configuracao = carregarConfiguracao({
      ...BASE,
      NODE_ENV: 'development',
      CHAVE_SEGREDOS: CHAVE_SEGREDOS_EXEMPLO,
      CHAVE_HMAC: CHAVE_HMAC_EXEMPLO,
    });
    expect(configuracao.CHAVE_HMAC).toBe(CHAVE_HMAC_EXEMPLO);
  });
});

describe('carregarConfiguracao: armazenamento', () => {
  it('em produção exige o armazenamento e a URL pública das imagens, sem mostrar valores', () => {
    expect(() =>
      carregarConfiguracao({
        ...BASE,
        NODE_ENV: 'production',
        ARMAZENAMENTO_CHAVE_SECRETA: 'segredo-1234',
      }),
    ).toThrow(/ARMAZENAMENTO_ENDPOINT: obrigatória em produção/);
    try {
      carregarConfiguracao({
        ...BASE,
        NODE_ENV: 'production',
        ARMAZENAMENTO_CHAVE_SECRETA: 'segredo-1234',
      });
    } catch (erro) {
      expect((erro as Error).message).not.toContain('segredo-1234');
    }
  });

  it('fora de produção, o armazenamento é opcional', () => {
    expect(
      carregarConfiguracao({ ...BASE, NODE_ENV: 'development' }).ARMAZENAMENTO_BUCKET,
    ).toBeUndefined();
  });
});
