import { Inject, Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import type { ConsumidorEvento } from '../../infra/eventos/consumidores.js';
import {
  type DadosJobEmailRedefinicao,
  type DadosJobEmailSenhaAlterada,
  type DadosJobEvento,
  FILA_EMAILS,
  idJobEmailRedefinicao,
  idJobEmailSenhaAlterada,
  TAREFA_ENVIAR_EMAIL_REDEFINICAO,
  TAREFA_ENVIAR_EMAIL_SENHA_ALTERADA,
} from '../../infra/filas/filas.js';

/** Enfileira os e-mails de senha (etapa 6, fatia 3b). A loja vem do contexto do job, nunca dos dados. */
@Injectable()
export class EmailSenhaConsumidor implements ConsumidorEvento {
  readonly nome = 'email-senha';
  readonly tipos = ['senha.redefinicao_solicitada', 'senha.alterada'];

  constructor(
    @Inject(FILA_EMAILS) private readonly fila: Queue,
    private readonly contexto: ContextoRequisicao,
  ) {}

  async tratar({ tipo, agregadoId, eventoId }: DadosJobEvento): Promise<void> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    if (tipo === 'senha.redefinicao_solicitada') {
      const dados: DadosJobEmailRedefinicao = { tenantId, redefinicaoId: agregadoId };
      const jobId = idJobEmailRedefinicao(dados);
      await this.fila.add(TAREFA_ENVIAR_EMAIL_REDEFINICAO, dados, { jobId });
    } else if (tipo === 'senha.alterada') {
      const dados: DadosJobEmailSenhaAlterada = { tenantId, usuarioId: agregadoId, eventoId };
      const jobId = idJobEmailSenhaAlterada(dados);
      await this.fila.add(TAREFA_ENVIAR_EMAIL_SENHA_ALTERADA, dados, { jobId });
    }
  }
}
