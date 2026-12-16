import { Module } from '@nestjs/common';
import { CatalogoModule } from '../catalogo/catalogo.module.js';
import { CarrinhoController } from './carrinho.controller.js';
import { CarrinhoService } from './carrinho.service.js';
import { GuardVitrine } from './guard-vitrine.js';
import { ResolucaoLojaService } from './resolucao-loja.service.js';
import { VitrineCatalogoService } from './vitrine-catalogo.service.js';
import { VitrineController } from './vitrine.controller.js';
import { VitrineService } from './vitrine.service.js';

/**
 * Vitrine pública (decisão 0005): resolução Host → loja, com cache, as leituras da loja e o
 * carrinho do visitante.
 * Exporta a resolução para quem muda o status da loja (Master) invalidar o cache.
 */
@Module({
  imports: [CatalogoModule],
  controllers: [VitrineController, CarrinhoController],
  providers: [
    ResolucaoLojaService,
    GuardVitrine,
    VitrineService,
    VitrineCatalogoService,
    CarrinhoService,
  ],
  exports: [ResolucaoLojaService],
})
export class VitrineModule {}
