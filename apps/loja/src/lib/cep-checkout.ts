import 'server-only';
import { cepSchema } from '@ecommerce/contratos';
import { cookies } from 'next/headers';

/*
 * CEP do frete no checkout (fatia 3b). Fica num cookie HttpOnly curto, nunca na URL (iria para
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

/** Grava o CEP já validado. Só em Server Action. */
export async function gravarCepDoCheckout(cep: string): Promise<void> {
  (await cookies()).set(NOME_COOKIE_CEP, cep, {
    httpOnly: true,
    secure: PRODUCAO,
    sameSite: 'lax',
    path: '/',
    maxAge: VALIDADE_CEP_S,
  });
}
