const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Toda chave de dado de loja no Redis começa por `tenant:{id}:` (seção 5). */
export function chaveRedisDaLoja(tenantId: string, ...partes: string[]): string {
  if (!UUID.test(tenantId)) throw new Error('Chave de Redis sem loja válida.');
  if (partes.length === 0 || partes.some((parte) => parte.length === 0 || parte.includes(':'))) {
    throw new Error('Partes da chave de Redis vazias ou com ":".');
  }
  return `tenant:${tenantId.toLowerCase()}:${partes.join(':')}`;
}
