import { Module } from '@nestjs/common';
import { CatalogoModule } from '../catalogo/catalogo.module.js';
import { CotacaoFreteService } from '../frete/cotacao-frete.service.js';
import { FreteModule } from '../frete/frete.module.js';
import { PagamentosModule } from '../pagamentos/pagamentos.module.js';
import { PedidosModule } from '../pedidos/pedidos.module.js';
import { VerificacaoHumanaModule } from '../verificacao-humana/verificacao-humana.module.js';
import { CarrinhoController } from './carrinho.controller.js';
import { CarrinhoService } from './carrinho.service.js';
import { CheckoutController } from './checkout.controller.js';
import { CheckoutService } from './checkout.service.js';
import { GuardVitrine } from './guard-vitrine.js';
import { ResolucaoLojaService } from './resolucao-loja.service.js';
import { VitrineCatalogoService } from './vitrine-catalogo.service.js';
import { VitrineController } from './vitrine.controller.js';
import { VitrineService } from './vitrine.service.js';

/**
 * Vitrine pública (decisão 0005): resolução Host → loja, com cache, as leituras da loja o
 * carrinho do visitante e o checkout (decisão 0006).
 * Exporta a resolução para quem muda o status da loja (Master) invalidar o cache.
 */
@Module({
  imports: [CatalogoModule, PedidosModule, FreteModule, VerificacaoHumanaModule, PagamentosModule],
  controllers: [VitrineController, CarrinhoController, CheckoutController],
  providers: [
    ResolucaoLojaService,
    GuardVitrine,
    VitrineService,
    VitrineCatalogoService,
    CarrinhoService,
    CheckoutService,
    // Cotação do frete (fatia 8c): só na API, com os tetos da vitrine.
    CotacaoFreteService,
  ],
  exports: [ResolucaoLojaService],
})
export class VitrineModule {}
