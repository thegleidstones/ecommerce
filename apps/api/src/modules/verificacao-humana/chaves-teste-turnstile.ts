/*
 * Chaves públicas de teste da Cloudflare (developers.cloudflare.com/turnstile/troubleshooting/testing):
 * aprovam ou recusam sempre, sem desafio de verdade.
 */
const SITE_TESTE = /^[123]x0{20}[A-Z]{2}$/;
const SECRETA_TESTE = /^[123]x0{31}AA$/;

export const chaveSiteDeTeste = (chave: string): boolean => SITE_TESTE.test(chave);
export const chaveSecretaDeTeste = (chave: string): boolean => SECRETA_TESTE.test(chave);
