import { type DynamicModule, Module } from '@nestjs/common';
import type { Servico } from '@ecommerce/contratos';
import { EstadoProcesso } from './estado-processo.service.js';
import { SaudeController } from './saude.controller.js';
import { SERVICO, SaudeService } from './saude.service.js';

@Module({})
export class SaudeModule {
  static registrar(servico: Servico): DynamicModule {
    return {
      module: SaudeModule,
      controllers: [SaudeController],
      providers: [{ provide: SERVICO, useValue: servico }, EstadoProcesso, SaudeService],
      exports: [EstadoProcesso],
    };
  }
}
