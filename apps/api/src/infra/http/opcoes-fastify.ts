import { randomUUID } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import type { FastifyServerOptions } from 'fastify';
import type { Configuracao } from '../../config/configuracao.js';

export const CABECALHO_REQUEST_ID = 'x-request-id';

/** Só ids curtos e sem caracteres especiais: o valor vai para logs e para a auditoria. */
const REQUEST_ID_VALIDO = /^[A-Za-z0-9._-]{8,64}$/;

/**
 * Usa o x-request-id recebido (do proxy ou de outro serviço) só se tiver formato seguro;
 * caso contrário, gera um novo. Evita injeção em logs e ids enormes na auditoria.
 */
export function gerarRequestId(requisicao: { headers: IncomingHttpHeaders }): string {
  const recebido = requisicao.headers[CABECALHO_REQUEST_ID];
  return typeof recebido === 'string' && REQUEST_ID_VALIDO.test(recebido) ? recebido : randomUUID();
}

/** Opções do Fastify comuns à API, ao worker e aos testes e2e. */
export function opcoesFastify(configuracao: Pick<Configuracao, 'TRUST_PROXY'>): {
  requestIdHeader: false;
  genReqId: typeof gerarRequestId;
  trustProxy: FastifyServerOptions['trustProxy'];
} {
  return {
    // O cabeçalho é lido e validado em gerarRequestId, nunca aceito como veio.
    requestIdHeader: false,
    genReqId: gerarRequestId,
    trustProxy: proxiesConfiaveis(configuracao.TRUST_PROXY),
  };
}

/** Número de saltos vira função (os tipos do Fastify não aceitam número); lista vai como está. */
function proxiesConfiaveis(valor: Configuracao['TRUST_PROXY']): FastifyServerOptions['trustProxy'] {
  if (typeof valor !== 'number') return valor;
  const saltos = valor;
  return (_endereco: string, salto: number) => salto < saltos;
}
