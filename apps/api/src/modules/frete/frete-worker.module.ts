import { Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import { Queue } from 'bullmq';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { conexaoFila, registrarErrosFila } from '../../infra/filas/filas.module.js';
import { FILA_RENOVACAO_FRETE, NOME_FILA_RENOVACAO_FRETE } from '../../infra/filas/filas.js';
import { FreteModule } from './frete.module.js';
import { RenovacaoFreteService } from './renovacao-frete.service.js';
import { TarefasRenovacao } from './tarefas-renovacao.js';

/** Parte do frete que só roda no worker: a renovação diária dos tokens (fatia 8a). */
@Module({
  imports: [FreteModule],
  providers: [
    {
      provide: FILA_RENOVACAO_FRETE,
      inject: [CONFIGURACAO],
      useFactory: (configuracao: Configuracao) =>
        registrarErrosFila(
          new Queue(NOME_FILA_RENOVACAO_FRETE, {
            connection: conexaoFila(configuracao),
            prefix: configuracao.FILAS_PREFIXO,
            defaultJobOptions: {
              attempts: 1,
              removeOnComplete: true,
              removeOnFail: { count: 100 },
            },
          }),
        ),
    },
    RenovacaoFreteService,
    TarefasRenovacao,
  ],
})
export class FreteWorkerModule implements OnApplicationShutdown {
  constructor(@Inject(FILA_RENOVACAO_FRETE) private readonly fila: Queue) {}

  async onApplicationShutdown(): Promise<void> {
    await this.fila.close();
  }
}
