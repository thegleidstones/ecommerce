import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import { AUTENTICADOR, type Autenticador } from './autenticador.js';
import { METADADO_PUBLICA, METADADO_TIPO_ACESSO, type TipoAcesso } from './metadados.js';

/**
 * Guard global, com negação por padrão: a rota precisa declarar @Publica(), @AcessoLojista(...) ou
 * @AcessoEquipe(...). Rota sem declaração responde 403 (e a suíte de isolamento falha).
 */
@Injectable()
export class GuardAutenticacao implements CanActivate {
  private readonly logger = new Logger(GuardAutenticacao.name);

  constructor(
    private readonly reflector: Reflector,
    @Inject(AUTENTICADOR) private readonly autenticador: Autenticador,
  ) {}

  async canActivate(execucao: ExecutionContext): Promise<boolean> {
    const alvos = [execucao.getHandler(), execucao.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(METADADO_PUBLICA, alvos)) return true;

    const tipo = this.reflector.getAllAndOverride<TipoAcesso | undefined>(
      METADADO_TIPO_ACESSO,
      alvos,
    );
    if (!tipo) {
      this.logger.error(`rota sem declaração de acesso: ${execucao.getClass().name}`);
      throw new ForbiddenException();
    }

    const requisicao = execucao.switchToHttp().getRequest<FastifyRequest>();
    const principal = await this.autenticador.autenticar(requisicao, tipo);
    if (!principal) throw new UnauthorizedException();
    requisicao.principal = principal;
    return true;
  }
}
