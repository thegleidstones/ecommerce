import { Module } from '@nestjs/common';
import { AvisosContaService } from './avisos-conta.service.js';
import { ContatoLojaService } from './contato-loja.service.js';
import { PainelLojaController } from './painel-loja.controller.js';
import { PainelLojaService } from './painel-loja.service.js';

/** Mínimo do painel do lojista nesta etapa: a loja atual, o contato, o histórico e os avisos da pessoa. */
@Module({
  controllers: [PainelLojaController],
  providers: [PainelLojaService, ContatoLojaService, AvisosContaService],
})
export class PainelLojaModule {}
