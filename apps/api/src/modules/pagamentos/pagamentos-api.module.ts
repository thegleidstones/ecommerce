import { Module } from '@nestjs/common';
import { PagamentosModule } from './pagamentos.module.js';
import { WebhooksPagamentoController } from './webhooks-pagamento.controller.js';
import { WebhooksPagamentoService } from './webhooks-pagamento.service.js';

/** Parte HTTP de pagamentos (webhooks), só na API: o worker importa o PagamentosModule sem rotas. */
@Module({
  imports: [PagamentosModule],
  controllers: [WebhooksPagamentoController],
  providers: [WebhooksPagamentoService],
})
export class PagamentosApiModule {}
