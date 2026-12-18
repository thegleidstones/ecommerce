import { Module } from '@nestjs/common';
import { PagamentosModule } from '../pagamentos/pagamentos.module.js';
import { PedidosPainelController } from './pedidos-painel.controller.js';
import { PedidosPainelService } from './pedidos-painel.service.js';

/**
 * Pedidos no painel do lojista (etapa 4c; decisão 0007). Módulo à parte do PedidosModule, que fica
 * sem rotas porque o worker o importa. Registrado só no AppModule.
 */
@Module({
  // Estorno de divergentes (etapa 5, fatia 5a).
  imports: [PagamentosModule],
  controllers: [PedidosPainelController],
  providers: [PedidosPainelService],
})
export class PedidosPainelModule {}
