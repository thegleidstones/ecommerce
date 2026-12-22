import { createHash, createHmac } from 'node:crypto';
import { subchave } from './subchave.js';

/**
 * Token de um link enviado por e-mail: HMAC do id da linha, com uma subchave da CHAVE_SEGREDOS por
 * finalidade (o token de um tipo de link não serve no outro). A API (que grava o hash) e o worker (que monta o link) chegam ao mesmo valor, e
 * ele nunca passa pelo banco, pelo outbox nem pelo Redis. 43 caracteres em base64url.
 */
function tokenDoLink(chaveSegredos: string, finalidade: string, id: string): string {
  const chave = Buffer.from(chaveSegredos.split(':')[1] ?? '', 'base64');
  if (chave.length !== 32) throw new Error('CHAVE_SEGREDOS inválida.');
  return createHmac('sha256', subchave(chave, finalidade)).update(id).digest('base64url');
}

/** Convite do dono. */
export const tokenDoConvite = (chaveSegredos: string, conviteId: string) =>
  tokenDoLink(chaveSegredos, 'link-convite', conviteId);

/** Redefinição da senha do lojista. */
export const tokenDaRedefinicao = (chaveSegredos: string, redefinicaoId: string) =>
  tokenDoLink(chaveSegredos, 'link-redefinicao', redefinicaoId);

/** O que o banco guarda do token. */
export const hashDoToken = (token: string) => createHash('sha256').update(token).digest('hex');
