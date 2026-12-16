const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Toda chave de dado de loja no Redis começa por `tenant:{id}:` (seção 5). */
export function chaveRedisDaLoja(tenantId: string, ...partes: string[]): string {
  if (!UUID.test(tenantId)) throw new Error('Chave de Redis sem loja válida.');
  if (partes.length === 0 || partes.some((parte) => parte.length === 0 || parte.includes(':'))) {
    throw new Error('Partes da chave de Redis vazias ou com ":".');
  }
  return `tenant:${tenantId.toLowerCase()}:${partes.join(':')}`;
}

/**
 * Namespaces globais (sem loja): sessões de login, limites de tentativas e o cache endereço → loja
 * da vitrine (`host`, só id e status, decisão 0005). Não guardam dado de loja. Lista fechada: um
 * namespace novo exige revisão (decisão 0003).
 */
export const NAMESPACES_GLOBAIS = ['auth', 'limite', 'host'] as const;
export type NamespaceGlobal = (typeof NAMESPACES_GLOBAIS)[number];

export function chaveRedisGlobal(namespace: NamespaceGlobal, ...partes: string[]): string {
  if (!NAMESPACES_GLOBAIS.includes(namespace)) throw new Error('Namespace global não permitido.');
  if (partes.length === 0 || partes.some((parte) => parte.length === 0 || parte.includes(':'))) {
    throw new Error('Partes da chave de Redis vazias ou com ":".');
  }
  return `${namespace}:${partes.join(':')}`;
}
