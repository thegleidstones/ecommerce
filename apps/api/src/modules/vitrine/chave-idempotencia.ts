import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';

/**
 * Idempotency-Key, só a que veio assinada (assinatura v3, conferida pelo GuardVitrine), com o
 * formato de UUID já conferido. Nunca o cabeçalho cru.
 */
export const ChaveIdempotencia = createParamDecorator(
  (_dados: unknown, execucao: ExecutionContext): string | null =>
    execucao.switchToHttp().getRequest<FastifyRequest>().idempotenciaVitrine ?? null,
);
