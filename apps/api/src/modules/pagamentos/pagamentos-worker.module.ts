import { Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { Queue } from 'bullmq';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { conexaoFila, registrarErrosFila } from '../../infra/filas/filas.module.js';
import { FILA_TAREFAS, NOME_FILA_TAREFAS } from '../../infra/filas/filas.js';
import { PedidosModule } from '../pedidos/pedidos.module.js';
import { ConfirmacaoPagamentoService } from './confirmacao-pagamento.service.js';
import { ExpiracaoPedidosService } from './expiracao-pedidos.service.js';
import { PagamentosModule } from './pagamentos.module.js';
import { TarefasExpiracao } from './tarefas-expiracao.js';

/**
 * Parte de pagamentos que só roda no worker (fatia 5): a confirmação reaproveitável (consumidor de
 * `pagamento.notificado` e expiração), a expiração dos pedidos e a fila `tarefas` com o scheduler.
 */
@Module({
  imports: [PagamentosModule, PedidosModule],
  providers: [
    {
      provide: FILA_TAREFAS,
      inject: [CONFIGURACAO],
      useFactory: (configuracao: Configuracao) =>
        registrarErrosFila(
          new Queue(NOME_FILA_TAREFAS, {
            connection: conexaoFila(configuracao),
            prefix: configuracao.FILAS_PREFIXO,
            // Cada job define as suas (TarefasExpiracao); isto vale para o que vier sem opções.
            defaultJobOptions: {
              attempts: 1,
              removeOnComplete: true,
              removeOnFail: { count: 100 },
            },
          }),
        ),
    },
    ConfirmacaoPagamentoService,
    ExpiracaoPedidosService,
    TarefasExpiracao,
  ],
  exports: [ConfirmacaoPagamentoService, ExpiracaoPedidosService, TarefasExpiracao, FILA_TAREFAS],
})
export class PagamentosWorkerModule implements OnApplicationShutdown {
  constructor(@Inject(FILA_TAREFAS) private readonly fila: Queue) {}

  async onApplicationShutdown(): Promise<void> {
    await this.fila.close();
  }
}
