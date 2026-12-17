import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';

/** Token do carrinho, só o que veio no cabeçalho assinado (conferido pelo GuardVitrine). */
export const TokenCarrinho = createParamDecorator(
  (_dados: unknown, execucao: ExecutionContext): string | null =>
    execucao.switchToHttp().getRequest<FastifyRequest>().carrinhoVitrine ?? null,
);
