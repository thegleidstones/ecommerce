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

interface Opcoes {
  metodo?: string;
  cabecalhos?: Record<string, string>;
  corpo?: Buffer;
}

/**
 * Requisição com o Host da loja. Para `*.localhost` conecta em 127.0.0.1, porque o resolvedor do
 * Windows não resolve subdomínios de localhost (o proxy roteia pelo Host).
 */
function obter(subdominio: string, caminho: string, opcoes: Opcoes = {}): Promise<Resposta> {
  const url = new URL(caminho, base);
  const host = `${subdominio}.${url.host}`;
  const local = url.hostname.endsWith('localhost');
  return new Promise((resolver, rejeitar) => {
    const req = request(
      {
        host: local ? '127.0.0.1' : `${subdominio}.${url.hostname}`,
        port: url.port || 80,
        path: `${url.pathname}${url.search}`,
        method: opcoes.metodo ?? 'GET',
        headers: {
          host,
          ...opcoes.cabecalhos,
          ...(opcoes.corpo ? { 'content-length': String(opcoes.corpo.length) } : {}),
        },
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
    req.end(opcoes.corpo);
  });
}

/** Campos de um formulário multipart, como o navegador manda uma Server Action sem JavaScript. */
function multipart(campos: [string, string][]): { corpo: Buffer; tipo: string } {
  const fronteira = `fumaca${Date.now()}`;
  const partes = campos.map(
    ([nome, valor]) =>
      `--${fronteira}\r\nContent-Disposition: form-data; name="${nome}"\r\n\r\n${valor}\r\n`,
  );
  return {
    corpo: Buffer.from(`${partes.join('')}--${fronteira}--\r\n`),
    tipo: `multipart/form-data; boundary=${fronteira}`,
  };
}

const atributo = (tag: string, nome: string) =>
  new RegExp(`\\s${nome}="([^"]*)"`).exec(tag)?.[1] ?? null;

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

  it('carrinho: adiciona pelo formulário (sem JS) e lê o mesmo carrinho nas réplicas', async () => {
    const pagina = await obter('aurora', '/p/calca-jeans-reta');
    expect(pagina.status).toBe(200);
    const formulario = /<form[^>]*produto__compra[\s\S]*?<\/form>/.exec(pagina.corpo)?.[0] ?? '';
    const entradas = formulario.match(/<input[^>]*>/g) ?? [];
    const campos: [string, string][] = [];
    let opcaoEscolhida = false;
    for (const entrada of entradas) {
      const nome = atributo(entrada, 'name');
      const valor = atributo(entrada, 'value') ?? '';
      if (!nome) continue;
      if (atributo(entrada, 'type') === 'radio') {
        // Primeiro valor à venda de cada opção (a calça só tem tamanho).
        if (opcaoEscolhida || entrada.includes('disabled')) continue;
        opcaoEscolhida = true;
      }
      campos.push([nome, valor]);
    }
    expect(campos.some(([nome]) => nome.startsWith('$ACTION_'))).toBe(true);
    expect(opcaoEscolhida).toBe(true);

    const origem = `http://aurora.${new URL(base!).host}`;
    const { corpo, tipo } = multipart(campos);
    const enviado = await obter('aurora', '/p/calca-jeans-reta', {
      metodo: 'POST',
      cabecalhos: { 'content-type': tipo, origin: origem },
      corpo,
    });
    expect(enviado.status).toBe(303);
    expect(enviado.cabecalhos.location).toBe('/carrinho');
    const cookie = String(enviado.cabecalhos['set-cookie'] ?? '');
    expect(cookie).toMatch(/^__Host-carrinho=[A-Za-z0-9_-]{43};/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/SameSite=lax/i);
    const valor = cookie.split(';')[0]!;

    // O carrinho fica no Redis da API: qualquer réplica da loja (e da API) lê o mesmo.
    for (let i = 0; i < 6; i++) {
      const carrinho = await obter('aurora', '/carrinho', { cabecalhos: { cookie: valor } });
      expect(carrinho.status).toBe(200);
      expect(carrinho.cabecalhos['cache-control']).toBe('private, no-store');
      expect(carrinho.corpo).toContain('Calça Jeans Reta');
    }
    // O mesmo cookie no Host da Brisa não mostra o carrinho da Aurora.
    const outraLoja = await obter('brisa', '/carrinho', { cabecalhos: { cookie: valor } });
    expect(outraLoja.corpo).not.toContain('Calça Jeans Reta');
    expect(outraLoja.corpo).toContain('Seu carrinho está vazio');
    // Várias idas à loja e à API (página, ação, 7 leituras): mais que o tempo padrão do teste.
  }, 30_000);

  it('Server Action com Origin de outro endereço é recusada', async () => {
    const pagina = await obter('aurora', '/p/calca-jeans-reta');
    const acao = /name="(\$ACTION_ID_[^"]+)"/.exec(pagina.corpo)?.[1];
    expect(acao).toBeDefined();
    const { corpo, tipo } = multipart([
      [acao!, ''],
      ['produto', 'calca-jeans-reta'],
    ]);
    const resposta = await obter('aurora', '/p/calca-jeans-reta', {
      metodo: 'POST',
      cabecalhos: { 'content-type': tipo, origin: 'http://atacante.exemplo' },
      corpo,
    });
    expect(resposta.cabecalhos['set-cookie']).toBeUndefined();
    expect(resposta.status).not.toBe(303);
  });
});
