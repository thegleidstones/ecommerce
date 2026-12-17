import {
  type DynamicModule,
  Inject,
  Module,
  type OnApplicationShutdown,
  type Type,
} from '@nestjs/common';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import {
  OPCOES_PUBLICADOR,
  opcoesPublicador,
  PublicadorOutbox,
} from '../banco/publicador-outbox.js';
import { conexaoFila, registrarErrosFila } from '../filas/filas.module.js';
import {
  FILA_EVENTOS,
  FILA_EVENTOS_PROBLEMA,
  NOME_FILA_EVENTOS,
  NOME_FILA_EVENTOS_PROBLEMA,
} from '../filas/filas.js';
import { CONSUMIDORES_EVENTOS, type ConsumidorEvento } from './consumidores.js';
import { DespachanteEventos } from './despachante-eventos.js';

/**
 * Outbox no worker (decisão 0006): publicador (banco → fila `eventos`), despachante (fila →
 * consumidores) e a lista de consumidores, escolhida por quem registra o módulo.
 */
@Module({})
export class EventosWorkerModule implements OnApplicationShutdown {
  constructor(
    @Inject(FILA_EVENTOS) private readonly fila: Queue,
    @Inject(FILA_EVENTOS_PROBLEMA) private readonly problemas: Queue,
  ) {}

  /** `imports`: módulos de que os consumidores dependem (ex.: o provedor de pagamento). */
  static registrar(
    consumidores: Type<ConsumidorEvento>[],
    imports: NonNullable<DynamicModule['imports']> = [],
  ): DynamicModule {
    return {
      module: EventosWorkerModule,
      imports,
      providers: [
        {
          provide: FILA_EVENTOS,
          inject: [CONFIGURACAO],
          useFactory: (configuracao: Configuracao) =>
            registrarErrosFila(
              new Queue(NOME_FILA_EVENTOS, {
                // Sem fila offline: com o Redis fora, o envio do publicador falha na hora em vez de
                // acumular comandos na memória até ele voltar.
                connection: new Redis(configuracao.REDIS_URL, {
                  maxRetriesPerRequest: null,
                  enableOfflineQueue: false,
                  connectTimeout: 5_000,
                }),
                prefix: configuracao.FILAS_PREFIXO,
                defaultJobOptions: {
                  attempts: 8,
                  backoff: { type: 'exponential', delay: 2_000 },
                  // Mantém o job concluído (até 24 h ou 10 mil): um lote publicado de novo depois de uma
                  // falha no COMMIT não duplica. Além disso, vale a idempotência dos consumidores.
                  removeOnComplete: { age: 24 * 3600, count: 10_000 },
                  removeOnFail: { age: 7 * 24 * 3600 },
                },
              }),
            ),
        },
        {
          provide: FILA_EVENTOS_PROBLEMA,
          inject: [CONFIGURACAO],
          useFactory: (configuracao: Configuracao) =>
            registrarErrosFila(
              new Queue(NOME_FILA_EVENTOS_PROBLEMA, {
                connection: conexaoFila(configuracao),
                prefix: configuracao.FILAS_PREFIXO,
                // Sem consumidor: fica parada até a tela de problemas do Master. Só referências (ids,
                // tipo e nome do erro). A limpeza com prazo fica com essa tela (pendência da 0006).
                defaultJobOptions: { removeOnComplete: true, removeOnFail: true },
              }),
            ),
        },
        { provide: OPCOES_PUBLICADOR, inject: [CONFIGURACAO], useFactory: opcoesPublicador },
        ...consumidores,
        {
          provide: CONSUMIDORES_EVENTOS,
          inject: consumidores,
          useFactory: (...instancias: ConsumidorEvento[]) => instancias,
        },
        PublicadorOutbox,
        DespachanteEventos,
      ],
      exports: [FILA_EVENTOS, PublicadorOutbox],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all([this.fila.close(), this.problemas.close()]);
  }
}
