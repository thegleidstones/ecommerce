import { Global, Inject, Logger, Module, type OnApplicationShutdown } from '@nestjs/common';
import { Redis } from 'ioredis';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';

export const REDIS = Symbol('REDIS');

/**
 * Cliente Redis de uso geral (cache, sessões, contadores). As filas BullMQ terão conexões próprias.
 * Toda chave de dado de loja carrega a loja: use chaveRedisDaLoja (`tenant:{id}:...`).
 */
@Global()
@Module({
  providers: [
    {
      provide: REDIS,
      inject: [CONFIGURACAO],
      useFactory: (configuracao: Configuracao): Redis => {
        const cliente = new Redis(configuracao.REDIS_URL, {
          connectTimeout: 5_000,
          maxRetriesPerRequest: 1,
        });
        const logger = new Logger('RedisModule');
        cliente.on('error', (erro: Error) => {
          logger.warn(`erro na conexão com o Redis: ${erro.name}`);
        });
        return cliente;
      },
    },
  ],
  exports: [REDIS],
})
export class RedisModule implements OnApplicationShutdown {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async onApplicationShutdown(): Promise<void> {
    await this.redis.quit().catch(() => this.redis.disconnect());
  }
}
