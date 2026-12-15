import { type DynamicModule, Module } from '@nestjs/common';
import { ConfiguracaoModule } from './config/configuracao.module.js';
import type { Configuracao } from './config/configuracao.js';
import { BancoModule } from './infra/banco/banco.module.js';
import { RedisModule } from './infra/redis/redis.module.js';
import { SaudeModule } from './modules/saude/saude.module.js';

/**
 * Módulo raiz do worker: mesma imagem da API, outro comando (`node dist/worker.js`).
 * Consumidores de filas (BullMQ), publicador do outbox e tarefas agendadas (com lock) entram aqui.
 * Expõe só os health checks por HTTP.
 */
@Module({})
export class WorkerModule {
  static registrar(configuracao: Configuracao): DynamicModule {
    return {
      module: WorkerModule,
      imports: [
        ConfiguracaoModule.registrar(configuracao),
        BancoModule,
        RedisModule,
        SaudeModule.registrar('worker'),
      ],
    };
  }
}
