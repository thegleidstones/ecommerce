import { request } from 'node:http';
import { saudeProntoLojaRespostaSchema } from '@ecommerce/contratos';
import { describe, expect, it } from 'vitest';

/*
 * Fumaça contra a loja já rodando atrás do proxy (ex.: 2 réplicas da loja e da API, com o cache
 * compartilhado no Redis). Rode com:
 *   LOJA_URL_EXTERNA=http://lojas.localhost:8080 pnpm --filter @ecommerce/loja test
 * Usa as lojas da semente (aurora e brisa).
 */
const base = process.env.LOJA_URL_EXTERNA;

interface Resposta {
  status: number;
  cabecalhos: Record<string, string | string[] | undefined>;
  corpo: string;
}

/**
 * GET com o Host da loja. Para `*.localhost` conecta em 127.0.0.1, porque o resolvedor do Windows
 * não resolve subdomínios de localhost (o proxy roteia pelo Host).
 */
function obter(subdominio: string, caminho: string): Promise<Resposta> {
  const url = new URL(caminho, base);
  const host = `${subdominio}.${url.host}`;
  const local = url.hostname.endsWith('localhost');
  return new Promise((resolver, rejeitar) => {
    const req = request(
      {
        host: local ? '127.0.0.1' : `${subdominio}.${url.hostname}`,
        port: url.port || 80,
        path: url.pathname,
        headers: { host },
        timeout: 10_000,
      },
      (res) => {
        let corpo = '';
        res.setEncoding('utf8');
        res.on('data', (parte: string) => (corpo += parte));
        res.on('end', () =>
          resolver({ status: res.statusCode ?? 0, cabecalhos: res.headers, corpo }),
        );
      },
    );
    req.on('timeout', () => req.destroy(new Error('tempo_limite')));
    req.on('error', rejeitar);
    req.end();
  });
}

describe.skipIf(!base)('loja em execução (réplicas atrás do proxy)', () => {
  it('saúde: pronto com o Redis ok em 10 requisições', async () => {
    for (let i = 0; i < 10; i++) {
      const { status, corpo } = await obter('aurora', '/saude/pronto');
      expect(status).toBe(200);
      const saude = saudeProntoLojaRespostaSchema.parse(JSON.parse(corpo));
      expect(saude.dependencias.redis.status).toBe('ok');
    }
  });

  it('cada Host mostra só a própria loja, em 20 requisições alternadas', async () => {
    for (let i = 0; i < 20; i++) {
      const [aurora, brisa] = await Promise.all([obter('aurora', '/'), obter('brisa', '/')]);
      expect(aurora.status).toBe(200);
      expect(brisa.status).toBe(200);
      expect(aurora.corpo).toContain('Aurora');
      expect(aurora.corpo).not.toContain('Brisa');
      expect(brisa.corpo).toContain('Brisa');
      expect(brisa.corpo).not.toContain('Aurora');
    }
  });

  it('o HTML nunca sai de cache: nonce novo a cada resposta', async () => {
    const nonces = new Set<string>();
    for (let i = 0; i < 5; i++) {
      const { cabecalhos } = await obter('aurora', '/');
      const csp = String(cabecalhos['content-security-policy']);
      const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
      expect(nonce).toBeDefined();
      nonces.add(nonce ?? '');
    }
    expect(nonces.size).toBe(5);
  });

  it('loja inexistente responde 404, e o carrinho é private, no-store', async () => {
    expect((await obter('nao-existe-fumaca', '/')).status).toBe(404);
    const carrinho = await obter('aurora', '/carrinho');
    expect(carrinho.status).toBe(200);
    expect(carrinho.cabecalhos['cache-control']).toBe('private, no-store');
  });
});
