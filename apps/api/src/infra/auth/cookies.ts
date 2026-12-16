import type { CookieSerializeOptions } from '@fastify/cookie';

/**
 * Cookies de sessão. Prefixo __Host-: o navegador só aceita com Secure, Path=/ e sem Domain, então
 * nenhum outro subdomínio (vitrines, por exemplo) consegue gravar ou sobrepor o cookie da API.
 * Path não separa audiência; a separação real fica no registro da sessão no Redis (o domínio de
 * login), conferido pelo autenticador.
 */
export const COOKIES = {
  lojista: '__Host-sessao_lojista',
  equipe: '__Host-sessao_equipe',
  /** Senha da equipe conferida, segundo fator pendente (vale 5 min). */
  pre2faEquipe: '__Host-pre2fa_equipe',
} as const;

export function opcoesCookie(maxAgeSegundos?: number): CookieSerializeOptions {
  return {
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    ...(maxAgeSegundos ? { maxAge: maxAgeSegundos } : {}),
  };
}
