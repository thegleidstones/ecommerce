import { CABECALHO_ACESSO_ASSISTIDO } from '@ecommerce/contratos';
import type { FastifyRequest } from 'fastify';
import type { TipoAcesso } from './metadados.js';
import type { Principal } from './tipos.js';

/**
 * Reconhece quem fez a requisição. `tipo` é o domínio de login que a rota exige: só a sessão
 * desse domínio vale (o cookie do lojista nunca abre rota do Master, e vice-versa). A exceção é o
 * acesso assistido: ver dominioDaSessao.
 */
export interface Autenticador {
  autenticar(requisicao: FastifyRequest, tipo: TipoAcesso): Promise<Principal | null>;
}

export const AUTENTICADOR = Symbol('AUTENTICADOR');

/**
 * Qual sessão vale nesta requisição. Numa rota do lojista com o cabeçalho do acesso assistido, só a
 * da equipe, mesmo que o cabeçalho ou a sessão não valham: a pessoa pode ter as duas no mesmo
 * navegador, e uma nunca entra no lugar da outra.
 */
export function dominioDaSessao(requisicao: FastifyRequest, tipo: TipoAcesso): TipoAcesso {
  return requisicao.headers[CABECALHO_ACESSO_ASSISTIDO] === undefined ? tipo : 'equipe';
}
