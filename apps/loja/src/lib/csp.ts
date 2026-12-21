/** Páginas do comprador (carrinho, checkout e pedido): nunca em cache compartilhado. */
const PRIVADAS = /^\/(?:carrinho|checkout|pedido)(?:\/|$)/;

export function cachePrivado(caminho: string): boolean {
  return PRIVADAS.test(caminho);
}

/** Só o checkout mostra o desafio anti-robô (Turnstile), num iframe da Cloudflare. */
export function permiteDesafio(caminho: string): boolean {
  return /^\/checkout\/?$/.test(caminho);
}

/** Nonce novo por requisição: 16 bytes aleatórios em base64. */
export function gerarNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

export interface OpcoesCsp {
  nonce: string;
  /** Origem das imagens públicas (R2/CDN). */
  origemImagens: string | null;
  /** O React em desenvolvimento usa eval para montar pilhas de erro. Nunca em produção. */
  desenvolvimento: boolean;
  /** Libera o iframe do Turnstile (permiteDesafio). */
  desafio: boolean;
}

/**
 * CSP estrita da vitrine: só scripts e estilos da própria loja com o nonce da requisição, nada
 * de terceiros. Única exceção: o iframe do Turnstile no checkout. O script dele não precisa de
 * exceção (entra por um script com nonce, e vale o 'strict-dynamic'). Pixel e GA4 entram depois, com consentimento.
 */
export function montarCsp({ nonce, origemImagens, desenvolvimento, desafio }: OpcoesCsp): string {
  // Sem upgrade-insecure-requests: o HTTPS é garantido na borda (HSTS), e a diretiva quebraria as
  // imagens http:// do armazenamento local no compose.
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${desenvolvimento ? " 'unsafe-eval'" : ''}`,
    `style-src 'self' 'nonce-${nonce}'`,
    `img-src 'self'${origemImagens ? ` ${origemImagens}` : ''}`,
    "font-src 'self'",
    "connect-src 'self'",
    ...(desafio ? ['frame-src https://challenges.cloudflare.com'] : []),
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}
