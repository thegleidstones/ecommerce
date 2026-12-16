import { request } from 'node:http';
import { saudeProntoRespostaSchema } from '@ecommerce/contratos';
import { describe, expect, it } from 'vitest';

// Fumaça contra uma API já rodando (ex.: 2 réplicas atrás do proxy).
// Rode com API_URL_EXTERNA=http://api.localhost:8080 pnpm --filter @ecommerce/api test:e2e
const base = process.env.API_URL_EXTERNA;

/**
 * GET simples. Para `*.localhost` conecta em 127.0.0.1 e envia o Host original,
 * porque o resolvedor do Windows não resolve subdomínios de localhost (o proxy roteia pelo Host).
 */
function obter(url: URL): Promise<{ status: number; corpo: unknown }> {
  const local = url.hostname.endsWith('.localhost');
  return new Promise((resolver, rejeitar) => {
    const req = request(
      {
        host: local ? '127.0.0.1' : url.hostname,
        port: url.port || 80,
        path: url.pathname,
        headers: { host: url.host },
        timeout: 5_000,
      },
      (res) => {
        let dados = '';
        res.setEncoding('utf8');
        res.on('data', (parte: string) => (dados += parte));
        res.on('end', () =>
          resolver({ status: res.statusCode ?? 0, corpo: dados ? JSON.parse(dados) : null }),
        );
      },
    );
    req.on('timeout', () => req.destroy(new Error('tempo_limite')));
    req.on('error', rejeitar);
    req.end();
  });
}

describe.skipIf(!base)('saúde contra API em execução', () => {
  it('responde pronto em 20 requisições seguidas', async () => {
    for (let i = 0; i < 20; i++) {
      const { status, corpo } = await obter(new URL('/saude/pronto', base));
      expect(status).toBe(200);
      expect(saudeProntoRespostaSchema.parse(corpo).status).toBe('ok');
    }
  });

  it('não expõe /vitrine no endereço público da API (só a loja, pela rede interna)', async () => {
    for (const caminho of ['/vitrine', '/vitrine/loja', '/vitrine/carrinho']) {
      const { status } = await obter(new URL(caminho, base));
      expect(status).toBe(404);
    }
  });
});
