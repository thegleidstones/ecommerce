import { Inject, Injectable } from '@nestjs/common';
import type {
  AmbienteIntegracao,
  MetodoPagamento,
  ProvedorPagamentoNome,
} from '@ecommerce/contratos';
import type { IntegracaoParaAdaptador } from '../integracoes/integracoes.leitura.js';
import type { ProvedorPagamento } from './provedor-pagamento.js';

/**
 * Monta o adaptador de um provedor a partir da integração da loja (etapa 5; decisão 0008). Uma por
 * provedor, registrada por nome em FABRICAS_PAGAMENTO.
 */
export interface FabricaProvedorPagamento {
  readonly nome: ProvedorPagamentoNome;
  /** Pode ser usada neste ambiente (o falso só onde os adaptadores falsos valem). */
  readonly disponivel: boolean;
  /** O provedor não exige credencial (o falso). */
  readonly semCredenciais: boolean;
  /** Formas de pagamento que o adaptador sabe cobrar (etapa 5, fatia 4a). */
  readonly metodosSuportados: readonly MetodoPagamento[];
  /**
   * O que guardar (cifrado) das credenciais já validadas pelo contrato, e a dica para o lojista.
   * Sem o método: guarda como vieram, sem dica.
   */
  prepararCredenciais?(credenciais: Readonly<Record<string, unknown>>): CredenciaisPreparadas;
  /**
   * O ambiente da integração vale aqui (o sandbox do Asaas não vale em produção). Sem o método:
   * todos os que o contrato aceita.
   */
  ambientePermitido?(ambiente: AmbienteIntegracao): boolean;
  /**
   * IPs de onde o provedor envia webhooks (já normalizados como os tetos: rede /64 no IPv6). Falhas
   * vindas deles contam só no teto da loja, nunca no balde global (decisão 0008, A1).
   */
  readonly ipsWebhook?: ReadonlySet<string>;
  /** CredenciaisIlegiveisError se as credenciais guardadas não servem a este provedor. */
  montar(integracao: IntegracaoParaAdaptador): ProvedorPagamento;
}

export interface CredenciaisPreparadas {
  guardar: Readonly<Record<string, unknown>>;
  /** Só o fim da chave (ex.: "…a1b2"), ou null. Nunca o segredo. */
  dica: string | null;
}

export const FABRICAS_PAGAMENTO = Symbol('FABRICAS_PAGAMENTO');

/** Registro das fábricas por nome. */
@Injectable()
export class FabricasPagamento {
  private readonly porNome: ReadonlyMap<string, FabricaProvedorPagamento>;

  constructor(@Inject(FABRICAS_PAGAMENTO) fabricas: readonly FabricaProvedorPagamento[]) {
    this.porNome = new Map(fabricas.map((fabrica) => [fabrica.nome, fabrica]));
  }

  /** Provedores que as lojas podem conectar neste ambiente. */
  disponiveis(): ProvedorPagamentoNome[] {
    return [...this.porNome.values()].filter((f) => f.disponivel).map((f) => f.nome);
  }

  /** A fábrica do provedor, só se disponível neste ambiente. */
  fabrica(nome: string): FabricaProvedorPagamento | null {
    const fabrica = this.porNome.get(nome);
    return fabrica?.disponivel ? fabrica : null;
  }

  /** O IP (já normalizado) é de onde o provedor envia webhooks. */
  ipDoProvedor(nome: string, ip: string | null): boolean {
    return ip !== null && (this.porNome.get(nome)?.ipsWebhook?.has(ip) ?? false);
  }

  /** Formas que o provedor sabe cobrar (vazio se o provedor não existe). */
  metodosSuportados(nome: string): readonly MetodoPagamento[] {
    return this.porNome.get(nome)?.metodosSuportados ?? [];
  }

  /** O provedor não exige credencial (vale mesmo fora do ambiente em que está disponível). */
  semCredenciais(nome: string): boolean {
    return this.porNome.get(nome)?.semCredenciais ?? false;
  }

  /**
   * Adaptador da integração; null se o provedor, ou o ambiente da integração, não vale neste
   * ambiente. CredenciaisIlegiveisError se as credenciais guardadas não servem ao provedor.
   */
  montar(integracao: IntegracaoParaAdaptador): ProvedorPagamento | null {
    if (integracao.categoria !== 'pagamento') return null;
    const fabrica = this.fabrica(integracao.provedor);
    if (!fabrica || fabrica.ambientePermitido?.(integracao.ambiente) === false) return null;
    return fabrica.montar(integracao);
  }
}
