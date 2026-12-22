import { Module } from '@nestjs/common';
import { ContatoLojaService } from './contato-loja.service.js';
import { PainelLojaController } from './painel-loja.controller.js';
import { PainelLojaService } from './painel-loja.service.js';

/** Mínimo do painel do lojista nesta etapa: a loja atual, o contato e o histórico dela. */
@Module({
  controllers: [PainelLojaController],
  providers: [PainelLojaService, ContatoLojaService],
})
export class PainelLojaModule {}
