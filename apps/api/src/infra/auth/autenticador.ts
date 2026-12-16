import type { FastifyRequest } from 'fastify';
import type { TipoAcesso } from './metadados.js';
import type { Principal } from './tipos.js';

/**
 * Reconhece quem fez a requisição. `tipo` é o domínio de login que a rota exige: só a sessão
 * desse domínio vale (o cookie do lojista nunca abre rota do Master, e vice-versa).
 */
export interface Autenticador {
  autenticar(requisicao: FastifyRequest, tipo: TipoAcesso): Promise<Principal | null>;
}

export const AUTENTICADOR = Symbol('AUTENTICADOR');
