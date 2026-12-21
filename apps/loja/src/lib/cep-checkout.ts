import 'server-only';
import { cepSchema } from '@ecommerce/contratos';
import { cookies } from 'next/headers';
import { idOpcaoFreteValido } from './checkout';

/*
 * CEP do frete no checkout (fatia 3b) e a opção de frete escolhida (etapa 5, fatia 8c). Fica num cookie HttpOnly curto, nunca na URL (iria para
 * logs e para o Referer). Em produção com o prefixo __Host- (Secure, Path=/, sem Domain).
 */

const PRODUCAO = process.env.NODE_ENV === 'production';
export const NOME_COOKIE_CEP = PRODUCAO ? '__Host-checkout-cep' : 'checkout-cep';
const VALIDADE_CEP_S = 60 * 60;

/** CEP do cookie (8 dígitos), se houver um válido. */
export async function cepDoCheckout(): Promise<string | null> {
  const valor = (await cookies()).get(NOME_COOKIE_CEP)?.value;
  const cep = cepSchema.safeParse(valor);
  return cep.success ? cep.data : null;
}

const opcoesCookie = {
  httpOnly: true,
  secure: PRODUCAO,
  sameSite: 'lax',
  path: '/',
  maxAge: VALIDADE_CEP_S,
} as const;

/** Grava o CEP já validado e apaga a escolha do frete (era de outro CEP). Só em Server Action. */
export async function gravarCepDoCheckout(cep: string): Promise<void> {
  const jar = await cookies();
  jar.set(NOME_COOKIE_CEP, cep, opcoesCookie);
  // Remoção com as mesmas opções: o navegador recusa um __Host- sem Secure.
  jar.set(NOME_COOKIE_FRETE, '', { ...opcoesCookie, maxAge: 0 });
}

/*
 * Opção de frete escolhida (etapa 5, fatia 8c): só o id da cotação. O valor nunca sai daqui: a API
 * cota de novo e recusa (409 frete_alterado) um id que não está mais na cotação.
 */
export const NOME_COOKIE_FRETE = PRODUCAO ? '__Host-checkout-frete' : 'checkout-frete';
/** Opção escolhida no cookie, se houver uma bem formada. */
export async function freteDoCheckout(): Promise<string | null> {
  return idOpcaoFreteValido((await cookies()).get(NOME_COOKIE_FRETE)?.value);
}

/** Grava o id já validado. Só em Server Action. */
export async function gravarFreteDoCheckout(id: string): Promise<void> {
  (await cookies()).set(NOME_COOKIE_FRETE, id, opcoesCookie);
}
