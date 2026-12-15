import { type DynamicModule, Module } from '@nestjs/common';
import { ConfiguracaoModule } from './config/configuracao.module.js';
import type { Configuracao } from './config/configuracao.js';
import { BancoModule } from './infra/banco/banco.module.js';
import { RedisModule } from './infra/redis/redis.module.js';
import { SaudeModule } from './modules/saude/saude.module.js';

/** Módulo raiz da API (HTTP). Módulos de domínio entram aqui. */
@Module({})
export class AppModule {
  static registrar(configuracao: Configuracao): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ConfiguracaoModule.registrar(configuracao),
        BancoModule,
        RedisModule,
        SaudeModule.registrar('api'),
      ],
    };
  }
}
