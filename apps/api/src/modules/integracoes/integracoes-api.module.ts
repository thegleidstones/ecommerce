import { Module } from '@nestjs/common';
import { FreteModule } from '../frete/frete.module.js';
import { PagamentosModule } from '../pagamentos/pagamentos.module.js';
import { AutorizacaoFreteService } from './autorizacao-frete.service.js';
import { IntegracoesController } from './integracoes.controller.js';
import { IntegracoesService } from './integracoes.service.js';

/** Rotas do painel para as integrações (só na API). Os provedores vêm das fábricas de pagamentos e de frete. */
@Module({
  imports: [PagamentosModule, FreteModule],
  controllers: [IntegracoesController],
  providers: [IntegracoesService, AutorizacaoFreteService],
})
export class IntegracoesApiModule {}
