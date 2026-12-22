import { Injectable } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { type Autenticador, dominioDaSessao } from '../../src/infra/auth/autenticador.js';
import type { TipoAcesso } from '../../src/infra/auth/metadados.js';
import type { Principal } from '../../src/infra/auth/tipos.js';

export const CABECALHO_ATOR_TESTE = 'x-teste-ator';

/**
 * Só para testes (fica em test/, fora do build): reconhece "equipe:<id>" ou "lojista:<id>" no
 * cabeçalho x-teste-ator. Entra apenas por overrideProvider no módulo de teste.
 */
@Injectable()
export class AutenticadorFalso implements Autenticador {
  autenticar(requisicao: FastifyRequest, tipo: TipoAcesso): Promise<Principal | null> {
    const valor = requisicao.headers[CABECALHO_ATOR_TESTE];
    if (typeof valor !== 'string') return Promise.resolve(null);
    const [tipoAtor, id] = valor.split(':');
    // Como o real: só vale a identidade do domínio que a rota exige.
    const dominio = dominioDaSessao(requisicao, tipo);
    if (tipoAtor !== dominio || !id) return Promise.resolve(null);
    return Promise.resolve({ tipo: dominio, id });
  }
}
