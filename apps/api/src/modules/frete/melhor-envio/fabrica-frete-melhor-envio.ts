import { createHmac, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AmbienteIntegracao } from '@ecommerce/contratos';
import {
  adaptadoresFalsosPermitidos,
  CONFIGURACAO,
  type Configuracao,
} from '../../../config/configuracao.js';
import { CredenciaisIlegiveisError } from '../../integracoes/credenciais.js';
import type { IntegracaoParaAdaptador } from '../../integracoes/integracoes.leitura.js';
import type { FabricaProvedorFrete } from '../fabricas-frete.js';
import type { ProvedorFrete } from '../provedor-frete.js';
import {
  type AplicativoMelhorEnvio,
  ClienteMelhorEnvio,
  credenciaisMelhorEnvioSchema,
} from './cliente-melhor-envio.js';
import { ProvedorFreteMelhorEnvio } from './provedor-frete-melhor-envio.js';

/** Página do painel que recebe o retorno da autorização (fatia 8b). */
export const CAMINHO_RETORNO = '/integracoes/melhor-envio/retorno';

/**
 * Permissões pedidas ao lojista: cotação, etiqueta e rastreio. Todas já na 8a, para ele não ter de
 * autorizar de novo na 8d.
 */
export const PERMISSOES = [
  'shipping-calculate',
  'cart-read',
  'cart-write',
  'shipping-checkout',
  'shipping-generate',
  'shipping-print',
  'shipping-cancel',
  'shipping-tracking',
  'orders-read',
] as const;

type ConfiguracaoMelhorEnvio = Pick<
  Configuracao,
  | 'NODE_ENV'
  | 'PERMITIR_ADAPTADORES_FALSOS'
  | 'APP_VERSION'
  | 'PAINEL_URL'
  | 'MELHOR_ENVIO_URL_SANDBOX'
  | 'MELHOR_ENVIO_URL_PRODUCAO'
  | 'MELHOR_ENVIO_CLIENT_ID_SANDBOX'
  | 'MELHOR_ENVIO_CLIENT_ID_PRODUCAO'
  | 'MELHOR_ENVIO_CLIENT_SECRET_SANDBOX'
  | 'MELHOR_ENVIO_CLIENT_SECRET_PRODUCAO'
  | 'MELHOR_ENVIO_CONTATO'
  | 'MELHOR_ENVIO_TIMEOUT_MS'
>;

/** HMAC-SHA256 em base64: 32 bytes, 44 caracteres. */
const ASSINATURA = /^[A-Za-z0-9+/]{43}=$/;

/** O que a autorização e a renovação usam de um ambiente configurado. */
export interface AcessoMelhorEnvio {
  aplicativo: AplicativoMelhorEnvio;
  cliente: ClienteMelhorEnvio;
}

/**
 * Fábrica do Melhor Envio (etapa 5, fatia 8a). Cada ambiente precisa do aplicativo da plataforma
 * (client id e secret), do contato e do PAINEL_URL; sem eles, fica indisponível, e sem nenhum
 * ambiente o Melhor Envio não aparece. Em produção, o sandbox só vale onde os falsos valem (a
 * etiqueta de lá não existe).
 */
@Injectable()
export class FabricaFreteMelhorEnvio implements FabricaProvedorFrete {
  readonly nome = 'melhor_envio' as const;
  readonly semCredenciais = false;
  readonly cotacaoDisponivel = true;
  readonly exigeRemetente = true;
  readonly disponivel: boolean;
  private readonly acessos: Readonly<Record<AmbienteIntegracao, AcessoMelhorEnvio | null>>;
  private readonly urls: Readonly<Record<AmbienteIntegracao, string>>;
  private readonly log = new Logger(ProvedorFreteMelhorEnvio.name);

  constructor(@Inject(CONFIGURACAO) config: ConfiguracaoMelhorEnvio) {
    const semBarra = (url: string) => url.replace(/\/+$/, '');
    this.urls = {
      sandbox: semBarra(config.MELHOR_ENVIO_URL_SANDBOX),
      producao: semBarra(config.MELHOR_ENVIO_URL_PRODUCAO),
    };
    const log = new Logger('ClienteMelhorEnvio');
    const acesso = (
      ambiente: AmbienteIntegracao,
      clientId: string | undefined,
      clientSecret: string | undefined,
    ): AcessoMelhorEnvio | null => {
      const { MELHOR_ENVIO_CONTATO: contato, PAINEL_URL: painel } = config;
      if (!clientId || !clientSecret || !contato || !painel) return null;
      return {
        aplicativo: {
          clientId,
          clientSecret,
          redirectUri: `${semBarra(painel)}${CAMINHO_RETORNO}`,
        },
        cliente: new ClienteMelhorEnvio({
          urlBase: this.urls[ambiente],
          contato,
          versao: config.APP_VERSION,
          timeoutMs: config.MELHOR_ENVIO_TIMEOUT_MS,
          log: { warn: (dados, mensagem) => log.warn(dados, mensagem) },
        }),
      };
    };
    this.acessos = {
      sandbox: adaptadoresFalsosPermitidos(config)
        ? acesso(
            'sandbox',
            config.MELHOR_ENVIO_CLIENT_ID_SANDBOX,
            config.MELHOR_ENVIO_CLIENT_SECRET_SANDBOX,
          )
        : null,
      producao: acesso(
        'producao',
        config.MELHOR_ENVIO_CLIENT_ID_PRODUCAO,
        config.MELHOR_ENVIO_CLIENT_SECRET_PRODUCAO,
      ),
    };
    this.disponivel = this.acessos.sandbox !== null || this.acessos.producao !== null;
  }

  ambientePermitido(ambiente: AmbienteIntegracao): boolean {
    return this.acessos[ambiente] !== null;
  }

  /** null se o ambiente não está configurado (ou não vale) aqui. */
  acesso(ambiente: AmbienteIntegracao): AcessoMelhorEnvio | null {
    return this.acessos[ambiente];
  }

  /**
   * Assinatura do webhook (`X-ME-Signature`; fatia 8e): HMAC-SHA256 do corpo, em base64, com o
   * segredo do aplicativo de algum ambiente que vale aqui. Tempo constante, sem banco nem Redis.
   */
  assinaturaValida(assinatura: unknown, corpo: Buffer): boolean {
    if (typeof assinatura !== 'string' || !ASSINATURA.test(assinatura)) return false;
    const recebida = Buffer.from(assinatura, 'base64');
    return Object.values(this.acessos).some((acesso) => {
      if (!acesso) return false;
      const esperada = createHmac('sha256', acesso.aplicativo.clientSecret).update(corpo).digest();
      return recebida.length === esperada.length && timingSafeEqual(recebida, esperada);
    });
  }

  /** Página em que o lojista autoriza a plataforma, ou null sem o ambiente. */
  urlAutorizacao(ambiente: AmbienteIntegracao, state: string): string | null {
    const acesso = this.acessos[ambiente];
    if (!acesso) return null;
    const url = new URL(`${this.urls[ambiente]}/oauth/authorize`);
    url.search = new URLSearchParams({
      client_id: acesso.aplicativo.clientId,
      redirect_uri: acesso.aplicativo.redirectUri,
      response_type: 'code',
      state,
      scope: PERMISSOES.join(' '),
    }).toString();
    return url.toString();
  }

  montar(integracao: IntegracaoParaAdaptador): ProvedorFrete {
    const credenciais = credenciaisMelhorEnvioSchema.safeParse(integracao.credenciais);
    const acesso = this.acessos[integracao.ambiente];
    if (!credenciais.success || !acesso) throw new CredenciaisIlegiveisError();
    return new ProvedorFreteMelhorEnvio(acesso.cliente, credenciais.data, {
      warn: (dados, mensagem) => this.log.warn(dados, mensagem),
    });
  }
}
