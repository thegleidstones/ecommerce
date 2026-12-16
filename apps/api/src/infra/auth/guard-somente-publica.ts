import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { METADADO_PUBLICA } from './metadados.js';

/**
 * Guard global do worker: ele não autentica ninguém, então só rotas @Publica() (health checks)
 * respondem. Uma rota adicionada ao worker por engano responde 403 em vez de ficar aberta.
 */
@Injectable()
export class GuardSomentePublica implements CanActivate {
  private readonly logger = new Logger(GuardSomentePublica.name);

  constructor(private readonly reflector: Reflector) {}

  canActivate(execucao: ExecutionContext): boolean {
    const publica = this.reflector.getAllAndOverride<boolean>(METADADO_PUBLICA, [
      execucao.getHandler(),
      execucao.getClass(),
    ]);
    if (publica) return true;
    this.logger.error(`rota não pública no worker: ${execucao.getClass().name}`);
    throw new ForbiddenException();
  }
}
