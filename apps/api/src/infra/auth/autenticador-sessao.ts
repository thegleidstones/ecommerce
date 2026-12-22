import { Injectable } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { type Autenticador, dominioDaSessao } from './autenticador.js';
import { COOKIES } from './cookies.js';
import type { TipoAcesso } from './metadados.js';
import { SessoesService } from './sessoes.service.js';
import type { Principal } from './tipos.js';

/**
 * Autenticador real: lê o cookie do domínio da rota e confere a sessão no Redis. A sessão de
 * equipe só existe depois do segundo fator (a sessão pendente usa outro cookie e outra chave).
 */
@Injectable()
export class AutenticadorSessao implements Autenticador {
  constructor(private readonly sessoes: SessoesService) {}

  async autenticar(requisicao: FastifyRequest, tipo: TipoAcesso): Promise<Principal | null> {
    const dominio = dominioDaSessao(requisicao, tipo);
    const usuarioId = await this.sessoes.ler(dominio, requisicao.cookies[COOKIES[dominio]]);
    return usuarioId ? { tipo: dominio, id: usuarioId } : null;
  }
}
