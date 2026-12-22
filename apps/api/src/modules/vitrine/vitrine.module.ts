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
import { ResolucaoLojaModule } from './resolucao-loja.module.js';
import { VitrineCatalogoService } from './vitrine-catalogo.service.js';
import { VitrineController } from './vitrine.controller.js';
import { VitrineService } from './vitrine.service.js';

/**
 * Vitrine pública (decisão 0005): resolução Host → loja, com cache, as leituras da loja o
 * carrinho do visitante e o checkout (decisão 0006).
 */
@Module({
  imports: [
    CatalogoModule,
    PedidosModule,
    FreteModule,
    VerificacaoHumanaModule,
    PagamentosModule,
    ResolucaoLojaModule,
  ],
  controllers: [VitrineController, CarrinhoController, CheckoutController],
  providers: [
    GuardVitrine,
    VitrineService,
    VitrineCatalogoService,
    CarrinhoService,
    CheckoutService,
    // Cotação do frete (fatia 8c): só na API, com os tetos da vitrine.
    CotacaoFreteService,
  ],
})
export class VitrineModule {}
