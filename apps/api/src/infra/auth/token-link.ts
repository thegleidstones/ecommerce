import { createHash, createHmac } from 'node:crypto';
import { subchave } from './subchave.js';

/**
 * Token de um link enviado por e-mail (convite do dono): HMAC do id da linha, com subchave da
 * CHAVE_SEGREDOS. A API (que grava o hash) e o worker (que monta o link) chegam ao mesmo valor, e
 * ele nunca passa pelo banco, pelo outbox nem pelo Redis. 43 caracteres em base64url.
 */
export function tokenDoConvite(chaveSegredos: string, conviteId: string): string {
  const chave = Buffer.from(chaveSegredos.split(':')[1] ?? '', 'base64');
  if (chave.length !== 32) throw new Error('CHAVE_SEGREDOS inválida.');
  return createHmac('sha256', subchave(chave, 'link-convite'))
    .update(conviteId)
    .digest('base64url');
}

/** O que o banco guarda do token. */
export const hashDoToken = (token: string) => createHash('sha256').update(token).digest('hex');
