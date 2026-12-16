import { type DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfiguracaoModule } from './config/configuracao.module.js';
import type { Configuracao } from './config/configuracao.js';
import { GuardSomentePublica } from './infra/auth/guard-somente-publica.js';
import { BancoModule } from './infra/banco/banco.module.js';
import { ContextoModule } from './infra/contexto/contexto.module.js';
import { ErrosModule } from './infra/erros/erros.module.js';
import { RedisModule } from './infra/redis/redis.module.js';
import { SaudeModule } from './modules/saude/saude.module.js';

/**
 * Módulo raiz do worker: mesma imagem da API, outro comando (`node dist/worker.js`).
 * Consumidores de filas (BullMQ), publicador do outbox e tarefas agendadas (com lock) entram aqui.
 * Expõe só os health checks por HTTP (guard global: rota sem @Publica responde 403).
 * Jobs rodam com executarJobDaLoja (um contexto por job).
 */
@Module({})
export class WorkerModule {
  static registrar(configuracao: Configuracao): DynamicModule {
    return {
      module: WorkerModule,
      imports: [
        ConfiguracaoModule.registrar(configuracao),
        ContextoModule,
        ErrosModule,
        BancoModule,
        RedisModule,
        SaudeModule.registrar('worker'),
      ],
      providers: [{ provide: APP_GUARD, useClass: GuardSomentePublica }],
    };
  }
}
