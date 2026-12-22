import { Module } from '@nestjs/common';
import { CotacaoFreteService } from '../frete/cotacao-frete.service.js';
import { FreteModule } from '../frete/frete.module.js';
import { PagamentosModule } from '../pagamentos/pagamentos.module.js';
import { PedidosModule } from '../pedidos/pedidos.module.js';
import { CancelamentoPedidoService } from './cancelamento-pedido.service.js';
import { PedidosPainelController } from './pedidos-painel.controller.js';
import { PedidosPainelService } from './pedidos-painel.service.js';

/**
 * Pedidos no painel do lojista (etapa 4c; decisão 0007). Módulo à parte do PedidosModule, que fica
 * sem rotas porque o worker o importa. Registrado só no AppModule.
 */
@Module({
  // Estorno de divergentes (etapa 5, fatia 5a), etiqueta de envio (fatia 8d) e cancelamento do
  // pedido pago (fatia 9a).
  imports: [PagamentosModule, FreteModule, PedidosModule],
  controllers: [PedidosPainelController],
  // Cotação nova da etiqueta: só na API, com os tetos da loja (como na vitrine).
  providers: [PedidosPainelService, CancelamentoPedidoService, CotacaoFreteService],
})
export class PedidosPainelModule {}
