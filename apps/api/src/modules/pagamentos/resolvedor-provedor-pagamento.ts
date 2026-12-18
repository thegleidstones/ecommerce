import { Injectable, Logger } from '@nestjs/common';
import { CredenciaisIlegiveisError } from '../integracoes/credenciais.js';
import {
  type IntegracaoParaAdaptador,
  IntegracoesLeitura,
} from '../integracoes/integracoes.leitura.js';
import { FabricasPagamento } from './fabricas-pagamento.js';
import type { ProvedorPagamento } from './provedor-pagamento.js';

/**
 * Provedor de pagamento de cada loja (etapa 5, fatia 1; decisão 0008). Substitui o provedor global
 * da etapa 4: cada loja liga o seu em Integrações, com as próprias credenciais.
 *   - `daLoja(tenantId)`: o da integração ativa (checkout e cobrança de pedido novo).
 *   - `daLoja(tenantId, provedor)`: o daquele provedor, ativo ou não (cobranças antigas, webhook e
 *     reconsulta depois de trocar de provedor).
 * null quando a loja não tem a integração ou o provedor não vale neste ambiente (o falso em
 * produção). Sem fallback: nunca cai no falso por falta de integração. `tenantId` é a loja do
 * contexto (os adaptadores também a leem de lá). Credencial ilegível (chave trocada, linha
 * corrompida) conta como sem integração: o checkout recusa com 409 e o webhook responde 404.
 */
@Injectable()
export class ResolvedorProvedorPagamento {
  private readonly logger = new Logger(ResolvedorProvedorPagamento.name);

  constructor(
    private readonly leitura: IntegracoesLeitura,
    private readonly fabricas: FabricasPagamento,
  ) {}

  /** A loja tem integração de pagamento ativa e utilizável aqui. Não decifra credencial. */
  async temAtivo(tenantId: string): Promise<boolean> {
    const provedor = await this.leitura.provedorAtivo(tenantId, 'pagamento');
    return provedor !== null && this.fabricas.fabrica(provedor) !== null;
  }

  async daLoja(tenantId: string, provedor?: string): Promise<ProvedorPagamento | null> {
    let integracao: IntegracaoParaAdaptador | null;
    let adaptador: ProvedorPagamento | null;
    try {
      integracao =
        provedor === undefined
          ? await this.leitura.ativa(tenantId, 'pagamento')
          : await this.leitura.doProvedor(tenantId, 'pagamento', provedor);
      if (!integracao) return null;
      // A fábrica também recusa credencial fora do formato do provedor (como ilegível).
      adaptador = this.fabricas.montar(integracao);
    } catch (erro) {
      if (!(erro instanceof CredenciaisIlegiveisError)) throw erro;
      this.logger.warn({ provedor: provedor ?? 'ativo' }, 'credencial da integração ilegível');
      return null;
    }
    if (!adaptador) {
      this.logger.warn(
        { provedor: integracao.provedor },
        'integração de pagamento com provedor indisponível neste ambiente',
      );
    }
    return adaptador;
  }
}
