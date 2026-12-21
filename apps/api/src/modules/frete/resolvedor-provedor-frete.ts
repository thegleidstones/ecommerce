import { Injectable, Logger } from '@nestjs/common';
import { CredenciaisIlegiveisError } from '../integracoes/credenciais.js';
import { IntegracoesLeitura } from '../integracoes/integracoes.leitura.js';
import { FabricasFrete } from './fabricas-frete.js';
import type { ProvedorFrete } from './provedor-frete.js';

/** O adaptador e a integração de onde ele saiu (a chave do cache da cotação leva o id). */
export interface FreteAtivo {
  adaptador: ProvedorFrete;
  integracaoId: string;
}

/**
 * Provedor de frete ativo de cada loja (decisão 0009), no lugar do provedor global da etapa 4. null
 * quando a loja não tem integração ativa que cote neste ambiente, ou a credencial está ilegível: o
 * checkout recusa com 409 frete_indisponivel. Sem fallback: nunca cai no falso. `tenantId` é a loja
 * do contexto.
 */
@Injectable()
export class ResolvedorProvedorFrete {
  private readonly logger = new Logger(ResolvedorProvedorFrete.name);

  constructor(
    private readonly leitura: IntegracoesLeitura,
    private readonly fabricas: FabricasFrete,
  ) {}

  async daLoja(tenantId: string): Promise<FreteAtivo | null> {
    try {
      const integracao = await this.leitura.ativa(tenantId, 'frete');
      if (!integracao) return null;
      const adaptador = this.fabricas.fabrica(integracao.provedor)?.cotacaoDisponivel
        ? this.fabricas.montar(integracao)
        : null;
      if (!adaptador) {
        this.logger.warn(
          { provedor: integracao.provedor },
          'integração de frete com provedor indisponível neste ambiente',
        );
      }
      return adaptador ? { adaptador, integracaoId: integracao.id } : null;
    } catch (erro) {
      if (!(erro instanceof CredenciaisIlegiveisError)) throw erro;
      this.logger.warn('credencial da integração de frete ilegível');
      return null;
    }
  }
}
