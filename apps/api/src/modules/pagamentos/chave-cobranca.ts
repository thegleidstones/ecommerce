import { createHash } from 'node:crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** UUID versão 5 (RFC 9562): SHA-1 do namespace e do nome. Determinístico. */
export function uuidV5(namespace: string, nome: string): string {
  if (!UUID.test(namespace)) throw new Error('Namespace inválido para UUIDv5.');
  const hash = createHash('sha1')
    .update(Buffer.from(namespace.replace(/-/g, ''), 'hex'))
    .update(nome, 'utf8')
    .digest();
  const bytes = hash.subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Chave de idempotência da cobrança de um pedido: a mesma em toda entrega do evento e em todo
 * worker, então o provedor nunca cria uma segunda cobrança para a mesma tentativa.
 */
export function chaveCobranca(pedidoId: string, tentativa = 1): string {
  return uuidV5(pedidoId, `cobranca-${tentativa}`);
}
