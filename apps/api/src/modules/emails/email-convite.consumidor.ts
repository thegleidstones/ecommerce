import { Inject, Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import type { ConsumidorEvento } from '../../infra/eventos/consumidores.js';
import {
  type DadosJobEmailConvite,
  type DadosJobEvento,
  FILA_EMAILS,
  idJobEmailConvite,
  TAREFA_ENVIAR_EMAIL_CONVITE,
} from '../../infra/filas/filas.js';

/** Enfileira o convite do dono (etapa 6, fatia 3a). A loja vem do contexto do job, nunca dos dados. */
@Injectable()
export class EmailConviteConsumidor implements ConsumidorEvento {
  readonly nome = 'email-convite';
  readonly tipos = ['convite.criado'];

  constructor(
    @Inject(FILA_EMAILS) private readonly fila: Queue,
    private readonly contexto: ContextoRequisicao,
  ) {}

  async tratar(evento: DadosJobEvento): Promise<void> {
    const dados: DadosJobEmailConvite = {
      tenantId: this.contexto.tenantIdObrigatorio(),
      conviteId: evento.agregadoId,
    };
    await this.fila.add(TAREFA_ENVIAR_EMAIL_CONVITE, dados, { jobId: idJobEmailConvite(dados) });
  }
}
