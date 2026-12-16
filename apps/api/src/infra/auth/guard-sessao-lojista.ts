import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';

/**
 * Rotas do lojista que exigem só a sessão, sem loja (ex.: GET /painel/auth/sessao, que lista as
 * lojas do usuário). Nada de dado de loja passa por aqui: sem loja no contexto, o RLS não mostra nada.
 */
@Injectable()
export class GuardSessaoLojista implements CanActivate {
  canActivate(execucao: ExecutionContext): boolean {
    const requisicao = execucao.switchToHttp().getRequest<FastifyRequest>();
    if (requisicao.principal?.tipo !== 'lojista') throw new ForbiddenException();
    return true;
  }
}
