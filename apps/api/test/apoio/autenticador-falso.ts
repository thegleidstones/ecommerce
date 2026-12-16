import { Injectable } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type { Autenticador } from '../../src/infra/auth/autenticador.js';
import type { Principal } from '../../src/infra/auth/tipos.js';

export const CABECALHO_ATOR_TESTE = 'x-teste-ator';

/**
 * Só para testes (fica em test/, fora do build): reconhece "equipe:<id>" ou "lojista:<id>" no
 * cabeçalho x-teste-ator. Entra apenas por overrideProvider no módulo de teste.
 */
@Injectable()
export class AutenticadorFalso implements Autenticador {
  autenticar(requisicao: FastifyRequest): Promise<Principal | null> {
    const valor = requisicao.headers[CABECALHO_ATOR_TESTE];
    if (typeof valor !== 'string') return Promise.resolve(null);
    const [tipo, id] = valor.split(':');
    if ((tipo !== 'equipe' && tipo !== 'lojista') || !id) return Promise.resolve(null);
    return Promise.resolve({ tipo, id });
  }
}
