import { HttpException, HttpStatus } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { chaveRedisDaLoja } from './chaves.js';

/**
 * Limite por loja e por minuto no Redis (chave com a loja), contra abuso de URLs assinadas e de HEAD
 * no armazenamento. Passou do máximo: 429.
 */
export async function limitarPorMinuto(
  redis: Redis,
  tenantId: string,
  acao: string,
  maximo: number,
): Promise<void> {
  const minuto = Math.floor(Date.now() / 60_000).toString();
  const chave = chaveRedisDaLoja(tenantId, 'limite', acao, minuto);
  const [[, total]] = (await redis.multi().incr(chave).expire(chave, 120).exec()) as [
    [Error | null, number],
  ];
  if (total > maximo) {
    throw new HttpException(
      { mensagem: 'Muitos envios seguidos. Aguarde um minuto.' },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
