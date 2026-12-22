import { Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { autorDoContexto, registrarAuditoriaLoja } from '../../infra/auditoria/auditoria.js';
import { BancoLoja, type Transacao } from '../../infra/banco/banco-loja.service.js';
import { pagamentos, pedidos } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { EnviosService } from '../frete/envios.service.js';
import { pedirEstorno } from '../pagamentos/estorno-pagamento.js';
import { EstornoPagamentoService } from '../pagamentos/estorno-pagamento.service.js';
import { PedidosService } from '../pedidos/pedidos.service.js';
import {
  conflitoCancelamento,
  impedimentoCancelamento,
  pagamentoDoPedido,
} from './cancelamento-pedido.js';

/**
 * Cancelar um pedido pago (etapa 5, fatia 9a; decisão 0008). Numa transação só: o pedido passa a
 * `cancelado`, os itens voltam ao estoque e o estorno total fica `solicitado`, com os eventos e a
 * auditoria. O dinheiro volta pelo worker, no caminho do estorno de divergentes: se falhar, o pedido
 * continua cancelado e o dono tenta de novo. Dinheiro que já voltou (estorno no provedor ou
 * contestação perdida) não gera outro estorno.
 */
@Injectable()
export class CancelamentoPedidoService {
  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
    private readonly pedidos: PedidosService,
    private readonly envios: EnviosService,
    private readonly estornos: EstornoPagamentoService,
  ) {}

  /** 404 se o pedido não é da loja; 409 com o motivo (cancelamentoConflitoSchema). */
  async cancelar(pedidoId: string): Promise<void> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const doPedido = and(eq(pedidos.tenantId, tenantId), eq(pedidos.id, pedidoId));

    // O provedor é conferido antes da transação (lê a integração); o resto, de novo dentro dela.
    const previo = await this.banco.transacao(async (tx) => {
      const [pedido] = await tx.select({ status: pedidos.status }).from(pedidos).where(doPedido);
      return pedido
        ? {
            status: pedido.status,
            pagamento: pagamentoDoPedido(await this.pagamentosDo(tx, tenantId, pedidoId)),
          }
        : null;
    });
    if (!previo) throw new NotFoundException();
    // Antes de travar: num pedido que ainda aguarda pagamento, a cobrança e a expiração travam
    // pedido → pagamento, a ordem inversa da daqui.
    if (previo.status !== 'pago') throw conflitoCancelamento('nao_pago');
    const provedorConferido =
      previo.pagamento?.status === 'aprovado' &&
      (await this.estornos.provedorDisponivel(tenantId, previo.pagamento.provedor))
        ? previo.pagamento.provedor
        : null;

    await this.banco.transacao(async (tx) => {
      // Ordem das travas: pagamento, pedido, envio, estoque. A confirmação de pagamento trava
      // pagamento → pedido; a compra da etiqueta, pedido → envio.
      const pagamento = pagamentoDoPedido(await this.pagamentosDo(tx, tenantId, pedidoId, true));
      const [pedido] = await tx
        .select({ status: pedidos.status })
        .from(pedidos)
        .where(doPedido)
        .for('update');
      if (!pedido) throw new NotFoundException();
      const impedimento = impedimentoCancelamento({
        statusPedido: pedido.status,
        // Só com o pedido pago: num pedido já cancelado não há o que travar no envio.
        envio:
          pedido.status === 'pago'
            ? await this.envios.conferirParaCancelarPedido(tx, tenantId, pedidoId)
            : null,
        pagamento,
      });
      if (impedimento) throw conflitoCancelamento(impedimento);
      if (pagamento!.status === 'aprovado' && pagamento!.provedor !== provedorConferido) {
        throw conflitoCancelamento('pagamento_indisponivel');
      }

      await this.pedidos.transicionar(tx, tenantId, pedidoId, 'cancelado');
      const autor = autorDoContexto(this.contexto.atual());
      await registrarAuditoriaLoja(tx, autor, tenantId, {
        acao: 'pedido.cancelado',
        alvo: `pedido:${pedidoId}`,
        dados: { status_anterior: 'pago', status_novo: 'cancelado' },
      });
      if (pagamento!.status === 'aprovado') {
        await pedirEstorno(tx, autor, {
          tenantId,
          pagamentoId: pagamento!.id,
          provedor: pagamento!.provedor,
          motivo: 'pedido_cancelado',
          estadoAnterior: null,
          // O pedido só fica pago quando o valor recebido é o cobrado.
          valorRecebidoCentavos: pagamento!.valorCentavos,
        });
      }
    });
  }

  /** Pagamentos do pedido, do mais antigo ao mais novo; `travar` prende todos nessa ordem. */
  private async pagamentosDo(tx: Transacao, tenantId: string, pedidoId: string, travar = false) {
    const consulta = tx
      .select({
        id: pagamentos.id,
        status: pagamentos.status,
        provedor: pagamentos.provedor,
        idExterno: pagamentos.idExterno,
        valorCentavos: pagamentos.valorCentavos,
        divergencia: pagamentos.divergencia,
        contestacao: pagamentos.contestacao,
      })
      .from(pagamentos)
      .where(and(eq(pagamentos.tenantId, tenantId), eq(pagamentos.pedidoId, pedidoId)))
      .orderBy(asc(pagamentos.createdAt), asc(pagamentos.id));
    return travar ? consulta.for('update') : consulta;
  }
}
