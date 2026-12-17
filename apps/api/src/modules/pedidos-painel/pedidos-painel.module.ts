import { Module } from '@nestjs/common';
import { PedidosPainelController } from './pedidos-painel.controller.js';
import { PedidosPainelService } from './pedidos-painel.service.js';

/**
 * Pedidos no painel do lojista (etapa 4c; decisão 0007). Módulo à parte do PedidosModule, que fica
 * sem rotas porque o worker o importa. Registrado só no AppModule.
 */
@Module({
  controllers: [PedidosPainelController],
  providers: [PedidosPainelService],
})
export class PedidosPainelModule {}
