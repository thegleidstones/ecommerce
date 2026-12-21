import { NextResponse, type NextRequest } from 'next/server';
import { configuracao, origemImagens } from './lib/configuracao';
import { cachePrivado, gerarNonce, montarCsp, permiteDesafio } from './lib/csp';

/**
 * Antes de cada página: nonce novo e CSP estrita (decisão 0005). O nonce torna toda página
 * dinâmica. O cache fica nos dados da API, nunca no HTML (que leva o nonce).
 */
export function proxy(requisicao: NextRequest) {
  // Os únicos POST da loja são Server Actions. O Next confere Origin com Host, mas aceita a
  // chamada sem Origin (navegadores antigos): aqui ela é recusada, para fechar o CSRF de vez.
  if (requisicao.method === 'POST' && !requisicao.headers.get('origin')) {
    return new NextResponse(null, { status: 403 });
  }
  const nonce = gerarNonce();
  const csp = montarCsp({
    nonce,
    origemImagens: origemImagens(configuracao().IMAGENS_URL_PUBLICA),
    desenvolvimento: process.env.NODE_ENV === 'development',
    desafio: permiteDesafio(requisicao.nextUrl.pathname),
  });

  // Sobrescreve qualquer x-nonce que viesse do cliente.
  const cabecalhos = new Headers(requisicao.headers);
  cabecalhos.set('x-nonce', nonce);
  cabecalhos.set('content-security-policy', csp);

  const resposta = NextResponse.next({ request: { headers: cabecalhos } });
  resposta.headers.set('Content-Security-Policy', csp);
  resposta.headers.set('X-Content-Type-Options', 'nosniff');
  resposta.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  resposta.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (process.env.NODE_ENV === 'production') {
    // Só tem efeito em HTTPS (o navegador ignora em HTTP). Sem includeSubDomains: o domínio das
    // lojas é compartilhado com outros serviços, e isso fica decidido na borda.
    resposta.headers.set('Strict-Transport-Security', 'max-age=31536000');
  }
  if (cachePrivado(requisicao.nextUrl.pathname)) {
    resposta.headers.set('Cache-Control', 'private, no-store');
  }
  return resposta;
}

export const config = {
  matcher: [
    {
      // Arquivos estáticos não precisam de CSP nem de nonce. Os prefetches passam aqui também:
      // sem isso, um x-nonce enviado pelo cliente chegaria intacto à renderização. Os health
      // checks (/saude) devolvem JSON e precisam responder mesmo com a configuração inválida.
      source: '/((?!_next/static/|_next/image|favicon\\.ico$|saude/(?:vivo|pronto)$).*)',
    },
  ],
};
