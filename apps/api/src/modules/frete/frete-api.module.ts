import { Module } from '@nestjs/common';
import { DadosEnvioController } from './dados-envio.controller.js';
import { DadosEnvioService } from './dados-envio.service.js';

/** Rotas do painel para os dados de envio (só na API). */
@Module({ controllers: [DadosEnvioController], providers: [DadosEnvioService] })
export class FreteApiModule {}
