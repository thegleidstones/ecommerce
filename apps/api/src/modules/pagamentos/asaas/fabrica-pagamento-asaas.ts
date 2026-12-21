import { randomBytes } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { type AmbienteIntegracao, chaveApiAsaasSchema } from '@ecommerce/contratos';
import { z } from 'zod';
import {
  adaptadoresFalsosPermitidos,
  CONFIGURACAO,
  type Configuracao,
} from '../../../config/configuracao.js';
import { CredenciaisIlegiveisError, dicaDaCredencial } from '../../integracoes/credenciais.js';
import type { IntegracaoParaAdaptador } from '../../integracoes/integracoes.leitura.js';
import type { CredenciaisPreparadas } from '../../integracoes/registro-fabricas.js';
import type { FabricaProvedorPagamento } from '../fabricas-pagamento.js';
import type { ProvedorPagamento } from '../provedor-pagamento.js';
import { redeDoIp } from '../../vitrine/rede-ip.js';
import { ClienteAsaas } from './cliente-asaas.js';
import { ProvedorPagamentoAsaas } from './provedor-pagamento-asaas.js';

/**
 * Credenciais guardadas (cifradas) do Asaas: a chave de API do lojista e o token que o Asaas manda
 * no webhook (`asaas-access-token`, fatia 3c). O token é gerado aqui, nunca vem do cliente.
 */
export const credenciaisAsaasSchema = z.object({
  chaveApi: chaveApiAsaasSchema,
  tokenWebhook: z.string().regex(/^[A-Za-z0-9_-]{32,255}$/),
});
export type CredenciaisAsaas = z.infer<typeof credenciaisAsaasSchema>;

/** Token do webhook: 32 bytes aleatórios em base64url (43 caracteres, dentro dos 32 a 255 do Asaas). */
export function novoTokenWebhook(): string {
  return randomBytes(32).toString('base64url');
}

type ConfiguracaoAsaas = Pick<
  Configuracao,
  | 'NODE_ENV'
  | 'PERMITIR_ADAPTADORES_FALSOS'
  | 'API_URL_PUBLICA'
  | 'IPS_WEBHOOK_ASAAS'
  | 'ASAAS_URL_SANDBOX'
  | 'ASAAS_URL_PRODUCAO'
  | 'ASAAS_TIMEOUT_MS'
  | 'ASAAS_HOSTS_FATURA'
  | 'APP_VERSION'
>;

/**
 * Fábrica do Asaas (etapa 5, fatias 3b e 3c). O ambiente da integração (sandbox ou produção) escolhe
 * a URL. Credencial fora do formato conta como ilegível (o resolvedor a trata como "sem integração").
 * A URL do webhook leva a loja (`API_URL_PUBLICA/webhooks/pagamentos/asaas/<loja>`). Em produção, o
 * sandbox só vale onde os adaptadores falsos valem: no sandbox do Asaas qualquer um confirma uma
 * cobrança sem dinheiro, o que numa loja real seria um pagamento falso.
 */
@Injectable()
export class FabricaPagamentoAsaas implements FabricaProvedorPagamento {
  readonly nome = 'asaas' as const;
  readonly semCredenciais = false;
  /** Pix e cartão pela fatura hospedada (`invoiceUrl`; etapa 5, fatia 4a). */
  readonly metodosSuportados = ['pix', 'cartao'] as const;
  readonly disponivel = true;
  /** IPs oficiais do Asaas, já normalizados como os dos tetos (rede /64 no IPv6). */
  readonly ipsWebhook: ReadonlySet<string>;
  private readonly sandboxPermitido: boolean;
  private readonly log = new Logger('ClienteAsaas');
  private readonly hostsFatura: ReadonlySet<string>;

  constructor(@Inject(CONFIGURACAO) private readonly config: ConfiguracaoAsaas) {
    this.sandboxPermitido = adaptadoresFalsosPermitidos(config);
    this.ipsWebhook = new Set(config.IPS_WEBHOOK_ASAAS.map(redeDoIp));
    this.hostsFatura = new Set(config.ASAAS_HOSTS_FATURA);
  }

  ambientePermitido(ambiente: AmbienteIntegracao): boolean {
    return ambiente === 'producao' || this.sandboxPermitido;
  }

  /** Cada conexão (PUT) gera um token de webhook novo; a dica é o fim da chave de API. */
  prepararCredenciais(credenciais: Readonly<Record<string, unknown>>): CredenciaisPreparadas {
    const chaveApi = chaveApiAsaasSchema.parse(credenciais.chaveApi);
    const guardar: CredenciaisAsaas = { chaveApi, tokenWebhook: novoTokenWebhook() };
    return { guardar, dica: dicaDaCredencial(chaveApi) };
  }

  montar(integracao: IntegracaoParaAdaptador): ProvedorPagamento {
    const credenciais = credenciaisAsaasSchema.safeParse(integracao.credenciais);
    if (!credenciais.success) throw new CredenciaisIlegiveisError();
    const log = {
      warn: (dados: Record<string, unknown>, mensagem: string) => this.log.warn(dados, mensagem),
    };
    const cliente = new ClienteAsaas({
      urlBase:
        integracao.ambiente === 'producao'
          ? this.config.ASAAS_URL_PRODUCAO
          : this.config.ASAAS_URL_SANDBOX,
      chaveApi: credenciais.data.chaveApi,
      timeoutMs: this.config.ASAAS_TIMEOUT_MS,
      versao: this.config.APP_VERSION,
      log,
    });
    const base = this.config.API_URL_PUBLICA;
    return new ProvedorPagamentoAsaas(
      integracao.tenantId,
      cliente,
      {
        url: base ? `${base}/webhooks/pagamentos/asaas/${integracao.tenantId}` : null,
        token: credenciais.data.tokenWebhook,
      },
      this.hostsFatura,
      log,
    );
  }
}
