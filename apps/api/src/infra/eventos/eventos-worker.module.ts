import {
  type DynamicModule,
  Inject,
  Module,
  type OnApplicationShutdown,
  type Type,
} from '@nestjs/common';
import type { Queue } from 'bullmq';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import {
  OPCOES_PUBLICADOR,
  opcoesPublicador,
  PublicadorOutbox,
} from '../banco/publicador-outbox.js';
import { FILA_EVENTOS } from '../filas/filas.js';
import { CONSUMIDORES_EVENTOS, type ConsumidorEvento } from './consumidores.js';
import { DespachanteEventos } from './despachante-eventos.js';
import { criarFilaEventos } from './fila-eventos.js';

/**
 * Outbox no worker (decisão 0006): publicador (banco → fila `eventos`), despachante (fila →
 * consumidores) e a lista de consumidores, escolhida por quem registra o módulo.
 */
@Module({})
export class EventosWorkerModule implements OnApplicationShutdown {
  constructor(@Inject(FILA_EVENTOS) private readonly fila: Queue) {}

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
          useFactory: (configuracao: Configuracao) => criarFilaEventos(configuracao),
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
    await this.fila.close();
  }
}
