import { Inject, Injectable, Logger } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';
import {
  adaptadoresFalsosPermitidos,
  CONFIGURACAO,
  type Configuracao,
} from '../../config/configuracao.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import type { ConsumidorEvento } from '../../infra/eventos/consumidores.js';
import type { DadosJobEvento } from '../../infra/filas/filas.js';
import {
  CABECALHO_ASSINATURA_FALSO,
  corpoWebhookFalsoSchema,
  EVENTO_WEBHOOK_FALSO_PENDENTE,
  ProvedorPagamentoFalso,
} from './provedor-pagamento-falso.js';

/** Tempo máximo da chamada à API; passou disso, a fila tenta de novo. */
export const TIMEOUT_WEBHOOK_FALSO_MS = 5_000;

/**
 * Faz o papel do provedor falso depois de uma simulação (`pagamento_falso.webhook_pendente`; fatia
 * 4b): envia o webhook assinado por HTTP para a API, pelo mesmo caminho que um provedor real usaria.
 * Não 2xx: a fila repete. 401 (assinatura recusada): não adianta repetir. Só existe onde o falso
 * vale (fora de produção, ou com PERMITIR_ADAPTADORES_FALSOS=sim).
 */
@Injectable()
export class WebhookFalsoConsumidor implements ConsumidorEvento {
  readonly nome = 'webhook-falso';
  readonly tipos: readonly string[];
  private readonly logger = new Logger(WebhookFalsoConsumidor.name);
  private readonly apiUrl: string | null;

  constructor(
    @Inject(CONFIGURACAO) config: Configuracao,
    private readonly falso: ProvedorPagamentoFalso,
    private readonly contexto: ContextoRequisicao,
  ) {
    const ativo = adaptadoresFalsosPermitidos(config);
    // Sem o falso não há simulação: o consumidor não atende nada.
    this.tipos = ativo ? [EVENTO_WEBHOOK_FALSO_PENDENTE] : [];
    if (ativo && (!config.API_URL_INTERNA || !config.CHAVE_HMAC)) {
      throw new Error(
        'API_URL_INTERNA e CHAVE_HMAC são obrigatórias no worker com o pagamento falso.',
      );
    }
    this.apiUrl = config.API_URL_INTERNA?.replace(/\/+$/, '') ?? null;
  }

  async tratar(evento: DadosJobEvento): Promise<void> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const corpo = corpoWebhookFalsoSchema.safeParse(evento.dados);
    if (!corpo.success || !this.apiUrl) {
      throw new UnrecoverableError('webhook_falso:dados_invalidos');
    }
    const bruto = Buffer.from(JSON.stringify(corpo.data));
    const resposta = await fetch(`${this.apiUrl}/webhooks/pagamentos/falso/${tenantId}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [CABECALHO_ASSINATURA_FALSO]: this.falso.assinarWebhook(tenantId, bruto),
      },
      body: bruto,
      signal: AbortSignal.timeout(TIMEOUT_WEBHOOK_FALSO_MS),
      redirect: 'error',
    });
    // Descarta o corpo da resposta (libera a conexão); nunca vai para o log.
    await resposta.body?.cancel().catch(() => undefined);
    if (resposta.ok) return;
    this.logger.warn({ status: resposta.status }, 'webhook falso recusado pela API');
    if (resposta.status === 401) throw new UnrecoverableError('webhook_falso:assinatura_recusada');
    // A loja não tem (mais) a integração com o falso: repetir não muda nada.
    if (resposta.status === 404) throw new UnrecoverableError('webhook_falso:sem_integracao');
    throw new Error(`webhook_falso:status_${resposta.status}`);
  }
}
