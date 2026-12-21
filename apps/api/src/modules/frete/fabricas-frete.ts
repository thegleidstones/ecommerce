import { Inject, Injectable } from '@nestjs/common';
import type { ProvedorFreteNome } from '@ecommerce/contratos';
import type { IntegracaoParaAdaptador } from '../integracoes/integracoes.leitura.js';
import type { FabricaIntegracao, RegistroFabricas } from '../integracoes/registro-fabricas.js';
import type { ProvedorFrete } from './provedor-frete.js';

/**
 * Monta o adaptador de um provedor de frete a partir da integração da loja (decisão 0009). Uma por
 * provedor, registrada por nome em FABRICAS_FRETE.
 */
export interface FabricaProvedorFrete extends FabricaIntegracao {
  readonly nome: ProvedorFreteNome;
  /** Pode ser usada neste ambiente (o falso só onde os adaptadores falsos valem). */
  readonly disponivel: boolean;
  /** O provedor não exige credencial (o falso). */
  readonly semCredenciais: boolean;
  /** O adaptador já cota: sem isso a integração conecta e testa, mas não ativa (até a fatia 8c). */
  readonly cotacaoDisponivel: boolean;
  /** Ativar exige os dados de envio (remetente): o provedor cota a partir dele e gera etiqueta. */
  readonly exigeRemetente: boolean;
  /** CredenciaisIlegiveisError se as credenciais guardadas não servem a este provedor. */
  montar(integracao: IntegracaoParaAdaptador): ProvedorFrete;
}

export const FABRICAS_FRETE = Symbol('FABRICAS_FRETE');

/** Registro das fábricas de frete por nome. */
@Injectable()
export class FabricasFrete implements RegistroFabricas {
  private readonly porNome: ReadonlyMap<string, FabricaProvedorFrete>;

  constructor(@Inject(FABRICAS_FRETE) fabricas: readonly FabricaProvedorFrete[]) {
    this.porNome = new Map(fabricas.map((fabrica) => [fabrica.nome, fabrica]));
  }

  /** Provedores que as lojas podem conectar neste ambiente. */
  disponiveis(): ProvedorFreteNome[] {
    return [...this.porNome.values()].filter((f) => f.disponivel).map((f) => f.nome);
  }

  fabrica(nome: string): FabricaProvedorFrete | null {
    const fabrica = this.porNome.get(nome);
    return fabrica?.disponivel ? fabrica : null;
  }

  semCredenciais(nome: string): boolean {
    return this.porNome.get(nome)?.semCredenciais ?? false;
  }

  montar(integracao: IntegracaoParaAdaptador): ProvedorFrete | null {
    if (integracao.categoria !== 'frete') return null;
    const fabrica = this.fabrica(integracao.provedor);
    if (!fabrica || fabrica.ambientePermitido?.(integracao.ambiente) === false) return null;
    return fabrica.montar(integracao);
  }
}
