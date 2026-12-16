import { Module } from '@nestjs/common';
import { PainelLojaController } from './painel-loja.controller.js';
import { PainelLojaService } from './painel-loja.service.js';

/** Mínimo do painel do lojista nesta etapa: a loja atual e o histórico dela. */
@Module({
  controllers: [PainelLojaController],
  providers: [PainelLojaService],
})
export class PainelLojaModule {}
