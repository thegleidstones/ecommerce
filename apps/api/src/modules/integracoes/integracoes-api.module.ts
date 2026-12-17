import { Module } from '@nestjs/common';
import { PagamentosModule } from '../pagamentos/pagamentos.module.js';
import { IntegracoesController } from './integracoes.controller.js';
import { IntegracoesService } from './integracoes.service.js';

/** Rotas do painel para as integrações (só na API). Os provedores vêm das fábricas de pagamentos. */
@Module({
  imports: [PagamentosModule],
  controllers: [IntegracoesController],
  providers: [IntegracoesService],
})
export class IntegracoesApiModule {}
