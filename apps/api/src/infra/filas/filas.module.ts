import { Global, Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { ARMAZENAMENTO, criarArmazenamento } from '../armazenamento/armazenamento.js';
import { FILA_IMAGENS, NOME_FILA_IMAGENS } from './filas.js';

/** Conexão própria do BullMQ (exige maxRetriesPerRequest null). */
export function conexaoFila(configuracao: Configuracao): Redis {
  return new Redis(configuracao.REDIS_URL, { maxRetriesPerRequest: null, connectTimeout: 5_000 });
}

/**
 * Filas e armazenamento, para a API (produz jobs) e o worker (consome). O consumidor das imagens
 * fica só no worker (CatalogoWorkerModule).
 */
@Global()
@Module({
  providers: [
    {
      provide: FILA_IMAGENS,
      inject: [CONFIGURACAO],
      useFactory: (configuracao: Configuracao) =>
        new Queue(NOME_FILA_IMAGENS, {
          connection: conexaoFila(configuracao),
          prefix: configuracao.FILAS_PREFIXO,
          defaultJobOptions: {
            attempts: 4,
            backoff: { type: 'exponential', delay: 5_000 },
            removeOnComplete: { age: 24 * 3600, count: 1_000 },
            removeOnFail: { age: 7 * 24 * 3600 },
          },
        }),
    },
    {
      provide: ARMAZENAMENTO,
      inject: [CONFIGURACAO],
      useFactory: criarArmazenamento,
    },
  ],
  exports: [FILA_IMAGENS, ARMAZENAMENTO],
})
export class FilasModule implements OnApplicationShutdown {
  constructor(@Inject(FILA_IMAGENS) private readonly fila: Queue) {}

  async onApplicationShutdown(): Promise<void> {
    await this.fila.close();
  }
}
