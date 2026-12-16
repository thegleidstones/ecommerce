import { Module } from '@nestjs/common';
import { CatalogoModule } from '../catalogo/catalogo.module.js';
import { PedidosService } from './pedidos.service.js';

/**
 * Pedidos e reservas (etapa 4b; decisão 0006). Sem rotas ainda: o checkout (fatia 3) e os
 * consumidores de pagamento e expiração (fatias 4 e 5) usam o PedidosService.
 */
@Module({
  imports: [CatalogoModule],
  providers: [PedidosService],
  exports: [PedidosService],
})
export class PedidosModule {}
