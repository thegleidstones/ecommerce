import { Injectable } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { Principal } from './tipos.js';

/**
 * Reconhece quem fez a requisição (sessão da equipe ou do lojista). A implementação real
 * (Better Auth, sessão no Redis, 2FA da equipe) entra na etapa de autenticação.
 */
export interface Autenticador {
  autenticar(requisicao: FastifyRequest): Promise<Principal | null>;
}

export const AUTENTICADOR = Symbol('AUTENTICADOR');

/** Padrão enquanto não há login: ninguém é reconhecido, e toda rota protegida responde 401. */
@Injectable()
export class AutenticadorIndisponivel implements Autenticador {
  autenticar(): Promise<Principal | null> {
    return Promise.resolve(null);
  }
}
