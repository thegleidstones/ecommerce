import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { violouChaveEstrangeira } from '../../infra/banco/erros.js';
import { gravarEventoOutbox } from '../../infra/banco/outbox.js';
import { webhooksRecebidos } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { PROVEDOR_PAGAMENTO, type ProvedorPagamento } from './provedor-pagamento.js';

/** Evento do outbox gravado junto com o webhook aceito; a confirmação é o consumidor dele. */
export const EVENTO_PAGAMENTO_NOTIFICADO = 'pagamento.notificado';

type Cabecalhos = Readonly<Record<string, string | string[] | undefined>>;

/**
 * Recebe webhooks de pagamento (fatia 4b; decisão 0006). Confere a assinatura do provedor ativo e,
 * na loja do caminho, grava o webhook (deduplicado pelo id do evento no provedor) e o evento
 * `pagamento.notificado` na mesma transação. Nada do corpo é confiado: a confirmação consulta o
 * provedor antes de mudar o pedido. Nunca loga o corpo nem os cabeçalhos.
 */
@Injectable()
export class WebhooksPagamentoService {
  private readonly logger = new Logger(WebhooksPagamentoService.name);

  constructor(
    @Inject(PROVEDOR_PAGAMENTO) private readonly provedor: ProvedorPagamento,
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
  ) {}

  /** true se o webhook foi gravado agora; false se repetido. */
  async receber(
    nomeProvedor: string,
    tenantId: string,
    cabecalhos: Cabecalhos,
    corpoBruto: Buffer | undefined,
  ): Promise<boolean> {
    // Rota de um provedor que não é o ativo: como se não existisse.
    if (nomeProvedor !== this.provedor.nome) throw new NotFoundException();
    if (!corpoBruto || corpoBruto.length === 0) {
      throw new BadRequestException('Corpo do webhook ausente.');
    }
    const evento = this.provedor.validarWebhook(cabecalhos, corpoBruto, tenantId);
    if (!evento) {
      this.logger.warn({ provedor: nomeProvedor }, 'webhook de pagamento com assinatura inválida');
      throw new UnauthorizedException('Assinatura inválida.');
    }

    const atual = this.contexto.atual();
    try {
      return await this.contexto.executar(
        {
          requestId: atual?.requestId ?? null,
          tenantId,
          ator: { tipo: 'sistema', id: null },
          ip: atual?.ip ?? null,
        },
        () =>
          this.banco.transacao(async (tx) => {
            const [inserido] = await tx
              .insert(webhooksRecebidos)
              .values({
                tenantId,
                provedor: this.provedor.nome,
                eventoExternoId: evento.eventoExternoId,
                // Só o evento normalizado, nunca o corpo bruto do provedor.
                corpo: { eventoExternoId: evento.eventoExternoId, idExterno: evento.idExterno },
              })
              .onConflictDoNothing()
              .returning({ id: webhooksRecebidos.id });
            if (!inserido) return false;
            await gravarEventoOutbox(tx, {
              tenantId,
              tipo: EVENTO_PAGAMENTO_NOTIFICADO,
              agregadoId: inserido.id,
              dados: {
                provedor: this.provedor.nome,
                idExterno: evento.idExterno,
                webhookId: inserido.id,
              },
              chaveIdempotencia: `${EVENTO_PAGAMENTO_NOTIFICADO}:${this.provedor.nome}:${evento.eventoExternoId}`,
            });
            return true;
          }),
      );
    } catch (erro) {
      // Loja do caminho inexistente (FK de tenant_id).
      if (violouChaveEstrangeira(erro)) throw new NotFoundException();
      throw erro;
    }
  }
}
