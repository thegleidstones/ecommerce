import { Module } from '@nestjs/common';
import { EstoqueService } from '../catalogo/estoque.service.js';
import { PedidosService } from './pedidos.service.js';

/**
 * Pedidos e reservas (etapa 4b; decisão 0006). As rotas ficam na vitrine (checkout); os
 * consumidores de pagamento e expiração (fatias 4 e 5) também usam o PedidosService.
 * Sem controllers e sem importar o CatalogoModule (que tem rotas): o worker também importa este
 * módulo. O EstoqueService não guarda estado, então uma instância própria aqui é segura.
 */
@Module({
  providers: [PedidosService, EstoqueService],
  exports: [PedidosService],
})
export class PedidosModule {}
