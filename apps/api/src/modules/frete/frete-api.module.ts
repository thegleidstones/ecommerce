import { Module } from '@nestjs/common';
import { DadosEnvioController } from './dados-envio.controller.js';
import { DadosEnvioService } from './dados-envio.service.js';
import { FreteModule } from './frete.module.js';
import { WebhooksFreteController } from './webhooks-frete.controller.js';
import { WebhooksFreteService } from './webhooks-frete.service.js';

/** Só na API: rotas do painel para os dados de envio e o webhook de rastreio (fatia 8e). */
@Module({
  imports: [FreteModule],
  controllers: [DadosEnvioController, WebhooksFreteController],
  providers: [DadosEnvioService, WebhooksFreteService],
})
export class FreteApiModule {}
