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

/** Desfaz o escape de atributo do React (os campos ocultos das actions levam JSON). */
const semEscape = (valor: string) =>
  valor
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

const atributo = (tag: string, nome: string) => {
  const valor = new RegExp(`\\s${nome}="([^"]*)"`).exec(tag)?.[1];
  return valor === undefined ? null : semEscape(valor);
};

/** Campos de um formulário da página (inputs com nome), como o navegador os enviaria. */
function camposDoFormulario(html: string, classe: string): [string, string][] {
  const formulario = new RegExp(`<form[^>]*${classe}[\\s\\S]*?</form>`).exec(html)?.[0] ?? '';
  const campos: [string, string][] = [];
  for (const entrada of formulario.match(/<input[^>]*>/g) ?? []) {
    const nome = atributo(entrada, 'name');
    if (!nome) continue;
    const tipo = atributo(entrada, 'type');
    if ((tipo === 'radio' || tipo === 'checkbox') && !/\schecked=?/.test(entrada)) continue;
    campos.push([nome, atributo(entrada, 'value') ?? '']);
  }
  return campos;
}

/** CPF válido ao acaso: o teto por CPF da API sobrevive entre execuções. */
function novoCpf(): string {
  const d = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10));
  for (const n of [9, 10]) {
    const soma = d.reduce((s, x, i) => s + x * (n + 1 - i), 0);
    d.push(((soma * 10) % 11) % 10);
  }
  return d.join('');
}

const primeiroCookie = (cabecalho: string | string[] | undefined) =>
  String(Array.isArray(cabecalho) ? cabecalho[0] : (cabecalho ?? ''));

/** CSP estrita: só o nonce, sem inline, eval ou origem de terceiros nos scripts. */
function conferirCspEstrita(cabecalhos: Resposta['cabecalhos']) {
  const csp = String(cabecalhos['content-security-policy']);
  expect(csp).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic';/);
  expect(csp).toMatch(/style-src 'self' 'nonce-[A-Za-z0-9+/=]+';/);
  expect(csp).toContain("form-action 'self'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toContain("connect-src 'self';");
  expect(csp).not.toContain('unsafe-inline');
  expect(csp).not.toContain('unsafe-eval');
}

/** Adiciona a calça da semente pelo formulário (sem JS) e devolve o cookie do carrinho. */
async function adicionarCalca(): Promise<string> {
  const pagina = await obter('aurora', '/p/calca-jeans-reta');
  expect(pagina.status).toBe(200);
  const formulario = /<form[^>]*produto__compra[\s\S]*?<\/form>/.exec(pagina.corpo)?.[0] ?? '';
  const campos: [string, string][] = [];
  let opcaoEscolhida = false;
  for (const entrada of formulario.match(/<input[^>]*>/g) ?? []) {
    const nome = atributo(entrada, 'name');
    if (!nome) continue;
    if (atributo(entrada, 'type') === 'radio') {
      if (opcaoEscolhida || entrada.includes('disabled')) continue;
      opcaoEscolhida = true;
    }
    campos.push([nome, atributo(entrada, 'value') ?? '']);
  }
  const { corpo, tipo } = multipart(campos);
  const enviado = await obter('aurora', '/p/calca-jeans-reta', {
    metodo: 'POST',
    cabecalhos: { 'content-type': tipo, origin: `http://aurora.${new URL(base!).host}` },
    corpo,
  });
  expect(enviado.status).toBe(303);
  return primeiroCookie(enviado.cabecalhos['set-cookie']).split(';')[0]!;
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

  it('checkout sem JS: CEP em cookie, formulário cria o pedido, e a página do pedido abre nas réplicas', async () => {
    const origem = `http://aurora.${new URL(base!).host}`;
    const carrinho = await adicionarCalca();

    const inicio = await obter('aurora', '/checkout', { cabecalhos: { cookie: carrinho } });
    expect(inicio.status).toBe(200);
    expect(inicio.cabecalhos['cache-control']).toBe('private, no-store');
    conferirCspEstrita(inicio.cabecalhos);
    // O iframe do desafio anti-robô só existe no checkout.
    const cspDe = (cabecalhos: Resposta['cabecalhos']) =>
      String(cabecalhos['content-security-policy']);
    expect(cspDe(inicio.cabecalhos)).toContain('frame-src https://challenges.cloudflare.com;');
    const noCarrinho = await obter('aurora', '/carrinho', { cabecalhos: { cookie: carrinho } });
    expect(cspDe(noCarrinho.cabecalhos)).not.toContain('frame-src');
    expect(noCarrinho.corpo).toContain('href="/checkout"');
    // Layout mínimo: sem o menu de categorias da vitrine.
    expect(inicio.corpo).not.toContain('cabecalho__nav');

    // CEP: vai num cookie HttpOnly, nunca na URL.
    const camposCep = camposDoFormulario(inicio.corpo, 'checkout__cep').map(
      ([nome, valor]): [string, string] => [nome, nome === 'cep' ? '01310-100' : valor],
    );
    expect(camposCep.some(([nome]) => nome.startsWith('$ACTION_'))).toBe(true);
    const cep = multipart(camposCep);
    const comCep = await obter('aurora', '/checkout', {
      metodo: 'POST',
      cabecalhos: { 'content-type': cep.tipo, origin: origem, cookie: carrinho },
      corpo: cep.corpo,
    });
    expect(comCep.status).toBe(303);
    expect(comCep.cabecalhos.location).toBe('/checkout');
    const cookieCep = primeiroCookie(comCep.cabecalhos['set-cookie']);
    expect(cookieCep).toMatch(/^__Host-checkout-cep=01310100;/);
    expect(cookieCep).toMatch(/HttpOnly/i);
    expect(cookieCep).toMatch(/Secure/i);
    const cookies = `${carrinho}; ${cookieCep.split(';')[0]}`;

    const pagina = await obter('aurora', '/checkout', { cabecalhos: { cookie: cookies } });
    expect(pagina.status).toBe(200);
    expect(pagina.corpo).toContain('Calça Jeans Reta');
    const dados: Record<string, string> = {
      email: 'fumaca@exemplo.com',
      nome: 'Teste Fumaça',
      cpf: novoCpf(),
      telefone: '11987654321',
      logradouro: 'Av. Paulista',
      numero: '1000',
      bairro: 'Bela Vista',
      cidade: 'São Paulo',
    };
    const campos = camposDoFormulario(pagina.corpo, 'checkout__formulario').map(
      ([nome, valor]): [string, string] => [nome, dados[nome] ?? valor],
    );
    expect(campos.find(([nome]) => nome === 'chave')?.[1]).toMatch(/^[0-9a-f-]{36}$/);
    expect(campos.find(([nome]) => nome === 'metodoPagamento')?.[1]).toBe('pix');
    campos.push(['uf', 'SP']);
    const compra = multipart(campos);
    const enviado = await obter('aurora', '/checkout', {
      metodo: 'POST',
      cabecalhos: { 'content-type': compra.tipo, origin: origem, cookie: cookies },
      corpo: compra.corpo,
    });
    // Em caso de falha, mostra só o aviso da página.
    const avisos = enviado.corpo.match(/checkout__alerta[^<]*<[^<]*/g) ?? [];
    expect(enviado.status, avisos.join(' | ')).toBe(303);
    const destino = String(enviado.cabecalhos.location);
    expect(destino).toMatch(/^\/pedido\/[0-9a-f-]{36}$/);

    for (let i = 0; i < 4; i++) {
      const pedido = await obter('aurora', destino, { cabecalhos: { cookie: carrinho } });
      expect(pedido.status).toBe(200);
      expect(pedido.cabecalhos['cache-control']).toBe('private, no-store');
      conferirCspEstrita(pedido.cabecalhos);
      expect(pedido.corpo).toContain('Aguardando pagamento');
      expect(pedido.corpo).toContain('Calça Jeans Reta');
      expect(pedido.corpo).not.toContain('fumaca@exemplo.com');
    }
    // O worker cria a cobrança (pedido.criado → provedor falso): o Pix aparece na página.
    const limitePix = Date.now() + 30_000;
    for (;;) {
      const pedido = await obter('aurora', destino, { cabecalhos: { cookie: carrinho } });
      if (pedido.corpo.includes('PIX-DE-TESTE-NAO-PAGAR')) {
        expect(pedido.corpo).toContain('id="pix-copia-cola"');
        expect(pedido.corpo).toMatch(/http-equiv="refresh" content="15"/);
        conferirCspEstrita(pedido.cabecalhos);
        break;
      }
      if (Date.now() > limitePix) throw new Error('o Pix não apareceu na página do pedido');
      await new Promise((r) => setTimeout(r, 500));
    }

    // Botão de teste (só com o pagamento falso): a Server Action simula, o worker envia o webhook
    // assinado para a API (qualquer réplica), a confirmação deixa o pedido pago e a página mostra.
    const comPix = await obter('aurora', destino, { cabecalhos: { cookie: carrinho } });
    expect(comPix.corpo).toContain('Simular pagamento (teste)');
    const simulacao = multipart(camposDoFormulario(comPix.corpo, 'pedido__simular'));
    const simulado = await obter('aurora', destino, {
      metodo: 'POST',
      cabecalhos: { 'content-type': simulacao.tipo, origin: origem, cookie: carrinho },
      corpo: simulacao.corpo,
    });
    expect(simulado.status).toBe(303);
    expect(simulado.cabecalhos.location).toBe(destino);
    const limitePago = Date.now() + 30_000;
    for (;;) {
      const pedido = await obter('aurora', destino, { cabecalhos: { cookie: carrinho } });
      if (pedido.corpo.includes('Pagamento confirmado')) {
        expect(pedido.corpo).toContain('<strong>Pago</strong>');
        expect(pedido.corpo).not.toContain('PIX-DE-TESTE-NAO-PAGAR');
        expect(pedido.corpo).not.toContain('http-equiv="refresh"');
        break;
      }
      if (Date.now() > limitePago) throw new Error('o pagamento simulado não foi confirmado');
      await new Promise((r) => setTimeout(r, 500));
    }
    // Sem o cookie do carrinho, ou na outra loja: a mesma 404.
    expect((await obter('aurora', destino)).status).toBe(404);
    expect((await obter('brisa', destino, { cabecalhos: { cookie: carrinho } })).status).toBe(404);
  }, 90_000);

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
