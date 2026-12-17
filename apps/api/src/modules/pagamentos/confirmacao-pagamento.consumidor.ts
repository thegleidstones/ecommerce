import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import type { ConsumidorEvento } from '../../infra/eventos/consumidores.js';
import type { DadosJobEvento } from '../../infra/filas/filas.js';
import {
  ConfirmacaoPagamentoService,
  type DesfechoConfirmacao,
} from './confirmacao-pagamento.service.js';
import { EVENTO_PAGAMENTO_NOTIFICADO } from './webhooks-pagamento.service.js';

export type { DesfechoConfirmacao, MotivoDivergencia } from './confirmacao-pagamento.service.js';

const dadosNotificacaoSchema = z.object({
  provedor: z.string().min(1),
  idExterno: z.string().min(1).max(200),
  webhookId: z.uuid(),
});

/**
 * Confirma o pagamento a partir de um webhook aceito (`pagamento.notificado`; fatia 4b, decisão
 * 0006). Valida o evento e entrega ao ConfirmacaoPagamentoService, que consulta o provedor e aplica
 * o resultado na loja do contexto.
 */
@Injectable()
export class ConfirmacaoPagamentoConsumidor implements ConsumidorEvento {
  readonly nome = 'confirmacao-pagamento';
  readonly tipos: readonly string[] = [EVENTO_PAGAMENTO_NOTIFICADO];
  private readonly logger = new Logger(ConfirmacaoPagamentoConsumidor.name);

  constructor(
    private readonly contexto: ContextoRequisicao,
    private readonly confirmacao: ConfirmacaoPagamentoService,
  ) {}

  async tratar(evento: DadosJobEvento): Promise<void> {
    await this.confirmar(evento);
  }

  /** Igual a tratar, devolvendo o desfecho (testes). */
  async confirmar(evento: DadosJobEvento): Promise<DesfechoConfirmacao> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const dados = dadosNotificacaoSchema.safeParse(evento.dados);
    if (!dados.success) {
      this.logger.warn({ eventoId: evento.eventoId }, 'notificação de pagamento malformada');
      return 'ignorado';
    }
    // Webhook de outro provedor (troca de provedor com eventos na fila): o ativo não o conhece.
    if (dados.data.provedor !== this.confirmacao.nomeProvedor) {
      this.logger.warn(
        { webhookId: dados.data.webhookId },
        'notificação de provedor que não é o ativo',
      );
      return 'ignorado';
    }
    return this.confirmacao.confirmarCobranca(tenantId, dados.data.idExterno);
  }
}
