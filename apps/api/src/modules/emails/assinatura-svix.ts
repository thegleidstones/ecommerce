import { createHmac, timingSafeEqual } from 'node:crypto';

/** Idade máxima do aviso, para os dois lados: barra a repetição de um aviso capturado. */
export const TOLERANCIA_SVIX_S = 5 * 60;

/** Cabeçalhos do aviso, ainda não conferidos. */
export interface CabecalhosSvix {
  id: unknown;
  timestamp: unknown;
  assinatura: unknown;
}

/**
 * Assinatura do Svix, usada pelo Resend: HMAC-SHA256 de `id.timestamp.corpo cru`, em base64, com a
 * chave que vem depois de `whsec_`. O cabeçalho pode trazer várias, separadas por espaço (troca de
 * segredo): basta uma `v1` conferir.
 */
export function assinaturaSvixValida(
  { id, timestamp, assinatura }: CabecalhosSvix,
  corpo: Buffer,
  segredo: string,
  agora = Date.now(),
): boolean {
  if (typeof id !== 'string' || typeof timestamp !== 'string' || typeof assinatura !== 'string') {
    return false;
  }
  if (!id || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(Math.floor(agora / 1000) - Number(timestamp)) > TOLERANCIA_SVIX_S) return false;
  const esperada = createHmac('sha256', Buffer.from(segredo.replace(/^whsec_/, ''), 'base64'))
    .update(`${id}.${timestamp}.`)
    .update(corpo)
    .digest();
  return assinatura.split(' ').some((item) => {
    if (!item.startsWith('v1,')) return false;
    const recebida = Buffer.from(item.slice(3), 'base64');
    return recebida.length === esperada.length && timingSafeEqual(recebida, esperada);
  });
}
