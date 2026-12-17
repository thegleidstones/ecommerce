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

describe('carregarConfiguracao: vitrine em produção', () => {
  const CHAVE_A = 'QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUE=';

  it('recusa a CHAVE_VITRINE igual a outra chave, sem mostrar o valor', () => {
    let mensagem = '';
    try {
      carregarConfiguracao({
        ...BASE,
        NODE_ENV: 'production',
        CHAVE_SEGREDOS: `v1:${CHAVE_A}`,
        CHAVE_VITRINE: CHAVE_A,
      });
    } catch (erro) {
      mensagem = (erro as Error).message;
    }
    expect(mensagem).toContain('CHAVE_VITRINE: igual a CHAVE_SEGREDOS');
    expect(mensagem).not.toContain(CHAVE_A);
  });

  it('recusa origem de loja no CORS', () => {
    expect(() =>
      carregarConfiguracao({
        ...BASE,
        NODE_ENV: 'production',
        DOMINIO_LOJAS: 'lojas.exemplo.com',
        CORS_ORIGINS: 'https://painel.exemplo.com,https://aurora.lojas.exemplo.com',
      }),
    ).toThrow(/CORS_ORIGINS: origem de loja não pode ter CORS/);
  });
});

describe('carregarConfiguracao: adaptadores falsos', () => {
  it('recusa o frete falso em produção, a não ser com a liberação explícita', () => {
    expect(() => carregarConfiguracao({ ...BASE, NODE_ENV: 'production' })).toThrow(
      /PROVEDOR_FRETE: adaptador de teste em produção/,
    );
    let mensagem = '';
    try {
      carregarConfiguracao({ ...BASE, NODE_ENV: 'production', PERMITIR_ADAPTADORES_FALSOS: 'sim' });
    } catch (erro) {
      mensagem = (erro as Error).message;
    }
    expect(mensagem).not.toContain('PROVEDOR_FRETE');
  });

  it('recusa o verificador humano falso em produção, a não ser com a liberação explícita', () => {
    expect(() => carregarConfiguracao({ ...BASE, NODE_ENV: 'production' })).toThrow(
      /VERIFICADOR_HUMANO: adaptador de teste em produção/,
    );
    let mensagem = '';
    try {
      carregarConfiguracao({ ...BASE, NODE_ENV: 'production', PERMITIR_ADAPTADORES_FALSOS: 'sim' });
    } catch (erro) {
      mensagem = (erro as Error).message;
    }
    expect(mensagem).not.toContain('VERIFICADOR_HUMANO');
    expect(carregarConfiguracao({ ...BASE, NODE_ENV: 'development' }).VERIFICADOR_HUMANO).toBe(
      'falso',
    );
  });

  it('recusa o pagamento falso em produção, a não ser com a liberação explícita', () => {
    expect(() => carregarConfiguracao({ ...BASE, NODE_ENV: 'production' })).toThrow(
      /PROVEDOR_PAGAMENTO: adaptador de teste em produção/,
    );
    let mensagem = '';
    try {
      carregarConfiguracao({ ...BASE, NODE_ENV: 'production', PERMITIR_ADAPTADORES_FALSOS: 'sim' });
    } catch (erro) {
      mensagem = (erro as Error).message;
    }
    expect(mensagem).not.toContain('PROVEDOR_PAGAMENTO');
    expect(carregarConfiguracao({ ...BASE, NODE_ENV: 'development' }).PROVEDOR_PAGAMENTO).toBe(
      'falso',
    );
    expect(() =>
      carregarConfiguracao({ ...BASE, NODE_ENV: 'development', PROVEDOR_PAGAMENTO: 'real' }),
    ).toThrow(/PROVEDOR_PAGAMENTO/);
  });

  it('fora de produção, o frete falso é o padrão', () => {
    expect(carregarConfiguracao({ ...BASE, NODE_ENV: 'development' }).PROVEDOR_FRETE).toBe(
      'fixo-falso',
    );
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
