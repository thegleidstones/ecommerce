import { Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { criarFilaEventos } from '../../infra/eventos/fila-eventos.js';
import { FILA_EVENTOS } from '../../infra/filas/filas.js';
import { PlataformaModule } from '../../infra/plataforma/plataforma.module.js';
import { MasterEventosController } from './master-eventos.controller.js';
import { MasterEventosService } from './master-eventos.service.js';

/** Problemas do outbox no Master. A API só lê os `failed` da fila e age neles: não consome nada. */
@Module({
  imports: [PlataformaModule],
  controllers: [MasterEventosController],
  providers: [
    {
      provide: FILA_EVENTOS,
      inject: [CONFIGURACAO],
      // Se a conexão cair, o comando pendente falha em vez de ser repetido na volta: um descarte
      // abandonado apagaria, minutos depois, o evento que alguém reenviou nesse meio-tempo.
      useFactory: (configuracao: Configuracao) =>
        criarFilaEventos(configuracao, { autoResendUnfulfilledCommands: false }),
    },
    MasterEventosService,
  ],
})
export class MasterEventosModule implements OnApplicationShutdown {
  constructor(@Inject(FILA_EVENTOS) private readonly fila: Queue) {}

  async onApplicationShutdown(): Promise<void> {
    await this.fila.close();
  }
}
