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
  type TipoEmailPedido,
} from '../../infra/filas/filas.js';
import { EVENTO_ENVIO_ENTREGUE, EVENTO_ENVIO_POSTADO } from '../frete/envios.js';

const dadosComPedidoSchema = z.object({ pedidoId: z.uuid() });

/** Evento → tipo do e-mail e onde está o id do pedido. */
const EMAIL_DO_EVENTO = new Map<string, { tipo: TipoEmailPedido; pedidoEm: 'agregado' | 'dados' }>([
  // Só na cobrança criada existem o código Pix e a fatura.
  ['pagamento.criado', { tipo: 'pedido_recebido', pedidoEm: 'dados' }],
  ['pedido.pago', { tipo: 'pedido_pago', pedidoEm: 'agregado' }],
  ['pedido.expirado', { tipo: 'pedido_expirado', pedidoEm: 'agregado' }],
  // Só o pedido que estava pago; o envio confere (etapa 5, fatia 9b).
  ['pedido.cancelado', { tipo: 'pedido_cancelado', pedidoEm: 'agregado' }],
  [EVENTO_ENVIO_POSTADO, { tipo: 'pedido_enviado', pedidoEm: 'dados' }],
  [EVENTO_ENVIO_ENTREGUE, { tipo: 'pedido_entregue', pedidoEm: 'dados' }],
]);

/**
 * Enfileira os e-mails do pedido (etapa 6, fatias 1 e 2a). Só enfileira: quem confere o estado e
 * envia é a fila `emails`. A loja vem do contexto do job, nunca dos dados.
 */
@Injectable()
export class EmailPedidoConsumidor implements ConsumidorEvento {
  readonly nome = 'email-pedido';
  readonly tipos: readonly string[] = [...EMAIL_DO_EVENTO.keys()];
  private readonly logger = new Logger(EmailPedidoConsumidor.name);

  constructor(
    @Inject(FILA_EMAILS) private readonly fila: Queue,
    private readonly contexto: ContextoRequisicao,
  ) {}

  async tratar(evento: DadosJobEvento): Promise<void> {
    const email = EMAIL_DO_EVENTO.get(evento.tipo);
    if (!email) return;
    const lidos = dadosComPedidoSchema.safeParse(
      email.pedidoEm === 'agregado' ? { pedidoId: evento.agregadoId } : evento.dados,
    );
    if (!lidos.success) {
      this.logger.warn({ eventoId: evento.eventoId }, 'evento do e-mail malformado');
      return;
    }
    const dados: DadosJobEmailPedido = {
      tenantId: this.contexto.tenantIdObrigatorio(),
      pedidoId: lidos.data.pedidoId,
      tipo: email.tipo,
    };
    await this.fila.add(TAREFA_ENVIAR_EMAIL_PEDIDO, dados, { jobId: idJobEmailPedido(dados) });
  }
}
