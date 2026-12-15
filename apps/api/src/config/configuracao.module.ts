import { type DynamicModule, Global, Module } from '@nestjs/common';
import { CONFIGURACAO, type Configuracao } from './configuracao.js';

@Global()
@Module({})
export class ConfiguracaoModule {
  static registrar(configuracao: Configuracao): DynamicModule {
    return {
      module: ConfiguracaoModule,
      providers: [{ provide: CONFIGURACAO, useValue: configuracao }],
      exports: [CONFIGURACAO],
    };
  }
}
