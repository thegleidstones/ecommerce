import { Queue } from 'bullmq';
import { Redis, type RedisOptions } from 'ioredis';
import type { Configuracao } from '../../config/configuracao.js';
import { registrarErrosFila } from '../filas/filas.module.js';
import { NOME_FILA_EVENTOS } from '../filas/filas.js';

/** Fila `eventos`, igual no worker (publica) e na API (problemas do Master, decisão 0011). */
export function criarFilaEventos(
  configuracao: Configuracao,
  opcoesRedis: Pick<RedisOptions, 'autoResendUnfulfilledCommands'> = {},
): Queue {
  return registrarErrosFila(
    new Queue(NOME_FILA_EVENTOS, {
      // Sem fila offline: com o Redis fora, o envio do publicador falha na hora em vez de
      // acumular comandos na memória até ele voltar.
      connection: new Redis(configuracao.REDIS_URL, {
        maxRetriesPerRequest: null,
        enableOfflineQueue: false,
        connectTimeout: 5_000,
        ...opcoesRedis,
      }),
      prefix: configuracao.FILAS_PREFIXO,
      defaultJobOptions: {
        attempts: 8,
        backoff: { type: 'exponential', delay: 2_000 },
        // Mantém o job concluído (até 24 h ou 10 mil): um lote publicado de novo depois de uma
        // falha no COMMIT não duplica. Além disso, vale a idempotência dos consumidores.
        removeOnComplete: { age: 24 * 3600, count: 10_000 },
        // Prazo da tela de problemas do Master: depois dele, o evento só existe em outbox_eventos.
        removeOnFail: { age: 30 * 24 * 3600 },
      },
    }),
  );
}
