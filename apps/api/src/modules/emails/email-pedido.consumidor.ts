import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { z } from 'zod';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import type { ConsumidorEvento } from '../../infra/eventos/consumidores.js';
import {
  type DadosJobEmailPedido,
  type DadosJobEvento,
  FILA_EMAILS,
  idJobEmailPedido,
  TAREFA_ENVIAR_EMAIL_PEDIDO,
} from '../../infra/filas/filas.js';

const dadosPagamentoCriadoSchema = z.object({ pedidoId: z.uuid() });

/**
 * Enfileira os e-mails do pedido (etapa 6, fatia 1). `pagamento.criado` dispara o "recebido" (só aí
 * existem o código Pix e a fatura) e `pedido.pago`, o "pago". Só enfileira: quem envia é a fila
 * `emails`. A loja vem do contexto do job, nunca dos dados.
 */
@Injectable()
export class EmailPedidoConsumidor implements ConsumidorEvento {
  readonly nome = 'email-pedido';
  readonly tipos: readonly string[] = ['pagamento.criado', 'pedido.pago'];
  private readonly logger = new Logger(EmailPedidoConsumidor.name);

  constructor(
    @Inject(FILA_EMAILS) private readonly fila: Queue,
    private readonly contexto: ContextoRequisicao,
  ) {}

  async tratar(evento: DadosJobEvento): Promise<void> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    let dados: DadosJobEmailPedido;
    if (evento.tipo === 'pedido.pago') {
      dados = { tenantId, pedidoId: evento.agregadoId, tipo: 'pedido_pago' };
    } else {
      const lidos = dadosPagamentoCriadoSchema.safeParse(evento.dados);
      if (!lidos.success) {
        this.logger.warn({ eventoId: evento.eventoId }, 'evento de pagamento malformado');
        return;
      }
      dados = { tenantId, pedidoId: lidos.data.pedidoId, tipo: 'pedido_recebido' };
    }
    await this.fila.add(TAREFA_ENVIAR_EMAIL_PEDIDO, dados, { jobId: idJobEmailPedido(dados) });
  }
}
