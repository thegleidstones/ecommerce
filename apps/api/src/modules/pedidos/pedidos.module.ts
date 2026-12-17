import { Module } from '@nestjs/common';
import { CatalogoModule } from '../catalogo/catalogo.module.js';
import { PedidosService } from './pedidos.service.js';

/**
 * Pedidos e reservas (etapa 4b; decisão 0006). As rotas ficam na vitrine (checkout); os
 * consumidores de pagamento e expiração (fatias 4 e 5) também usam o PedidosService.
 */
@Module({
  imports: [CatalogoModule],
  providers: [PedidosService],
  exports: [PedidosService],
})
export class PedidosModule {}
