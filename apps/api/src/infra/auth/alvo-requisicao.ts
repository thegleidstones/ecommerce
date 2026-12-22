import type { FastifyRequest } from 'fastify';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Método e rota para a auditoria, sem os parâmetros preenchidos: "GET /painel/pedidos/:id". */
export function alvoDaRequisicao(requisicao: FastifyRequest): string {
  return `${requisicao.method} ${requisicao.routeOptions.url ?? ''}`;
}

/** O primeiro parâmetro do caminho, se for um id. */
export function recursoDaRequisicao(requisicao: FastifyRequest): string | null {
  const [primeiro] = Object.values((requisicao.params ?? {}) as Record<string, unknown>);
  const id = typeof primeiro === 'string' ? primeiro.toLowerCase() : '';
  return UUID.test(id) ? id : null;
}
