import 'server-only';
import { randomBytes } from 'node:crypto';
import { tokenCarrinhoSchema, VALIDADE_CARRINHO_S } from '@ecommerce/contratos';
import { cookies } from 'next/headers';

/*
 * Cookie do carrinho (etapa 4a, fatia 5). Só o servidor da loja lê e escreve (HttpOnly). Em
 * produção leva o prefixo __Host- (exige Secure, Path=/ e nenhum Domain): outro subdomínio do
 * domínio das lojas não consegue plantar um carrinho aqui. Em dev (http) vai sem Secure.
 */

const PRODUCAO = process.env.NODE_ENV === 'production';
export const NOME_COOKIE_CARRINHO = PRODUCAO ? '__Host-carrinho' : 'carrinho';

/** Token do carrinho do visitante, se houver um cookie com formato válido. */
export async function tokenDoCarrinho(): Promise<string | null> {
  const valor = (await cookies()).get(NOME_COOKIE_CARRINHO)?.value;
  return valor && tokenCarrinhoSchema.safeParse(valor).success ? valor : null;
}

/**
 * Token atual ou um novo (32 bytes aleatórios), gravando o cookie por mais 7 dias. Só em Server
 * Action: o cookie não pode ser escrito durante a renderização.
 */
export async function garantirTokenDoCarrinho(): Promise<string> {
  const token = (await tokenDoCarrinho()) ?? randomBytes(32).toString('base64url');
  (await cookies()).set(NOME_COOKIE_CARRINHO, token, {
    httpOnly: true,
    secure: PRODUCAO,
    sameSite: 'lax',
    path: '/',
    maxAge: VALIDADE_CARRINHO_S,
  });
  return token;
}
