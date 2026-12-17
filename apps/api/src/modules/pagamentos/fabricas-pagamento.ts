import { Inject, Injectable } from '@nestjs/common';
import type { ProvedorPagamentoNome } from '@ecommerce/contratos';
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
  montar(integracao: IntegracaoParaAdaptador): ProvedorPagamento;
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

  /** O provedor não exige credencial (vale mesmo fora do ambiente em que está disponível). */
  semCredenciais(nome: string): boolean {
    return this.porNome.get(nome)?.semCredenciais ?? false;
  }

  /** Adaptador da integração; null se o provedor não está disponível neste ambiente. */
  montar(integracao: IntegracaoParaAdaptador): ProvedorPagamento | null {
    if (integracao.categoria !== 'pagamento') return null;
    return this.fabrica(integracao.provedor)?.montar(integracao) ?? null;
  }
}
