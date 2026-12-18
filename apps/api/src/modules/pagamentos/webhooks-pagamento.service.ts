import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { LimitesService } from '../../infra/auth/limites.service.js';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { violouChaveEstrangeira } from '../../infra/banco/erros.js';
import { gravarEventoOutbox } from '../../infra/banco/outbox.js';
import { webhooksRecebidos } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { AusenciaIntegracao } from '../integracoes/ausencia-integracao.js';
import { ipDesconhecido, redeDoIp } from '../vitrine/rede-ip.js';
import { FabricasPagamento } from './fabricas-pagamento.js';
import type { ProvedorPagamento } from './provedor-pagamento.js';
import { ResolvedorProvedorPagamento } from './resolvedor-provedor-pagamento.js';

/** Evento do outbox gravado junto com o webhook aceito; a confirmação é o consumidor dele. */
export const EVENTO_PAGAMENTO_NOTIFICADO = 'pagamento.notificado';

type Cabecalhos = Readonly<Record<string, string | string[] | undefined>>;

/** Sem adaptador para o webhook: 404; com `marcar`, também o cache negativo (loja sem a integração). */
class SemIntegracao extends Error {
  constructor(readonly marcar: boolean) {
    super('sem integração');
  }
}

/**
 * Recebe webhooks de pagamento (fatia 4b; decisões 0006 e 0008). Confere a assinatura com o
 * adaptador da integração DAQUELA loja com o provedor do caminho (ativa ou não: cobranças antigas
 * depois de trocar de provedor) e, na loja do caminho, grava o webhook (deduplicado pelo id do evento no provedor) e o evento
 * `pagamento.notificado` na mesma transação. Nada do corpo é confiado: a confirmação consulta o
 * provedor antes de mudar o pedido. Nunca loga o corpo nem os cabeçalhos.
 *
 * Tetos antes do banco (etapa 5, fatia 3a; risco M2 da 0008): validar exige ler a integração da
 * loja, então quem passou do teto de falhas por IP, ou inunda uma loja, recebe 429 sem consulta.
 * A falha conta antes do banco e é descontada quando o webhook é aceito (200): qualquer recusa
 * (404, 401, 400) fica contada, e uma rajada em paralelo não escapa do teto. Os IPs oficiais do
 * provedor do caminho contam só no teto de falhas da loja (fatia 3c; A1 da 0008).
 *
 * Cache negativo (fatia 3c; B1 da 0008): loja sem integração com o provedor (ou inexistente) fica
 * marcada no Redis por alguns minutos, e o 404 seguinte sai sem ir ao banco.
 */
@Injectable()
export class WebhooksPagamentoService {
  private readonly logger = new Logger(WebhooksPagamentoService.name);

  constructor(
    private readonly provedores: ResolvedorProvedorPagamento,
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
    private readonly limites: LimitesService,
    private readonly fabricas: FabricasPagamento,
    private readonly ausencia: AusenciaIntegracao,
  ) {}

  /** true se o webhook foi gravado agora; false se repetido. */
  async receber(
    nomeProvedor: string,
    tenantId: string,
    cabecalhos: Cabecalhos,
    corpoBruto: Buffer | undefined,
  ): Promise<boolean> {
    const atual = this.contexto.atual();
    // IPv6 pela rede /64. Sem o IP (proxy mal configurado), só o teto da loja vale.
    const ip = ipDesconhecido(atual?.ip) ? null : redeDoIp(atual.ip);
    const origem = {
      provedorDoIp: this.fabricas.ipDoProvedor(nomeProvedor, ip) ? nomeProvedor : null,
    };
    await this.limites.antesDoWebhook(tenantId, ip, origem);
    if (!corpoBruto || corpoBruto.length === 0) {
      throw new BadRequestException('Corpo do webhook ausente.');
    }
    if (await this.ausencia.marcada(tenantId, nomeProvedor)) throw new NotFoundException();
    try {
      const gravado = await this.contexto.executar(
        {
          requestId: atual?.requestId ?? null,
          tenantId,
          ator: { tipo: 'sistema', id: null },
          ip: atual?.ip ?? null,
        },
        async () => {
          // Loja inexistente ou sem integração com o provedor: como se a rota não existisse.
          const { adaptador, semIntegracao } = await this.provedores.resolver(
            tenantId,
            nomeProvedor,
          );
          if (!adaptador) throw new SemIntegracao(semIntegracao);
          return this.gravar(adaptador, tenantId, cabecalhos, corpoBruto);
        },
      );
      await this.limites.webhookAceito(tenantId, ip, origem);
      return gravado;
    } catch (erro) {
      // Provedor que não vale aqui ou credencial ilegível: 404 sem marca (a integração existe).
      if (erro instanceof SemIntegracao && !erro.marcar) throw new NotFoundException();
      // Sem a integração, ou loja do caminho inexistente (FK de tenant_id): 404 e marca.
      if (erro instanceof SemIntegracao || violouChaveEstrangeira(erro)) {
        await this.ausencia.marcar(tenantId, nomeProvedor);
        throw new NotFoundException();
      }
      throw erro;
    }
  }

  private async gravar(
    provedor: ProvedorPagamento,
    tenantId: string,
    cabecalhos: Cabecalhos,
    corpoBruto: Buffer,
  ): Promise<boolean> {
    const evento = provedor.validarWebhook(cabecalhos, corpoBruto, tenantId);
    if (!evento) {
      this.logger.warn({ provedor: provedor.nome }, 'webhook de pagamento com assinatura inválida');
      throw new UnauthorizedException('Assinatura inválida.');
    }
    return this.banco.transacao(async (tx) => {
      const [inserido] = await tx
        .insert(webhooksRecebidos)
        .values({
          tenantId,
          provedor: provedor.nome,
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
          provedor: provedor.nome,
          idExterno: evento.idExterno,
          webhookId: inserido.id,
        },
        chaveIdempotencia: `${EVENTO_PAGAMENTO_NOTIFICADO}:${provedor.nome}:${evento.eventoExternoId}`,
      });
      return true;
    });
  }
}
