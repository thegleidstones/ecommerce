import { Writable } from 'node:stream';
import { setTimeout as esperar } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { ContextoRequisicao } from '../contexto/contexto.js';
import { criarLogger } from './logger.js';

function capturar() {
  const linhas: Record<string, unknown>[] = [];
  const destino = new Writable({
    write(pedaco: Buffer, _codificacao, pronto) {
      linhas.push(JSON.parse(pedaco.toString()) as Record<string, unknown>);
      pronto();
    },
  });
  return {
    linhas,
    logger: criarLogger({ LOG_LEVEL: 'info', APP_VERSION: 'teste' }, 'api', destino),
  };
}

describe('logger', () => {
  it('cada log leva a loja e a requisição do próprio contexto, mesmo em paralelo', async () => {
    const { linhas, logger } = capturar();
    const contexto = new ContextoRequisicao();
    await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        contexto.executar(
          { requestId: `req-${i}`, tenantId: `loja-${i % 2}`, ator: null, ip: null },
          async () => {
            await esperar(Math.random() * 5);
            logger.info({ i }, 'trabalho');
          },
        ),
      ),
    );
    expect(linhas).toHaveLength(50);
    for (const linha of linhas) {
      const i = linha.i as number;
      expect(linha).toMatchObject({ request_id: `req-${i}`, tenant_id: `loja-${i % 2}` });
    }
  });

  it('fora de contexto não inventa loja', () => {
    const { linhas, logger } = capturar();
    logger.info('sem contexto');
    expect(linhas[0]).not.toHaveProperty('tenant_id');
  });

  it('oculta e-mail, documento, cabeçalho de autorização e URLs de banco', () => {
    const { linhas, logger } = capturar();
    logger.info({
      usuario: { email: 'ana@aurora.exemplo', documento: '52998224725' },
      req: { headers: { authorization: 'Bearer segredo' } },
      config: { DATABASE_URL: 'postgres://app:senha@host/db' },
    });
    const texto = JSON.stringify(linhas[0]);
    for (const segredo of ['ana@aurora.exemplo', '52998224725', 'Bearer segredo', 'senha@host']) {
      expect(texto).not.toContain(segredo);
    }
  });
});
