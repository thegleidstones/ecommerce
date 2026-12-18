import { Injectable, Logger } from '@nestjs/common';
import type { MetodoPagamento } from '@ecommerce/contratos';
import { CredenciaisIlegiveisError } from '../integracoes/credenciais.js';
import {
  type IntegracaoParaAdaptador,
  IntegracoesLeitura,
} from '../integracoes/integracoes.leitura.js';
import { FabricasPagamento } from './fabricas-pagamento.js';
import type { ProvedorPagamento } from './provedor-pagamento.js';

/**
 * Adaptador da loja, ou por que não há: `semIntegracao` só quando a loja não tem a integração (não
 * quando o provedor não vale neste ambiente ou a credencial está ilegível). O webhook usa a
 * diferença para o cache negativo.
 */
export type ResolucaoProvedor =
  | { adaptador: ProvedorPagamento; semIntegracao: false }
  | { adaptador: null; semIntegracao: boolean };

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

  /**
   * Formas de pagamento que a loja aceita agora (checkout; etapa 5, fatia 4a): as marcadas na
   * integração ativa que o provedor sabe cobrar. null sem integração ativa utilizável aqui. Não
   * decifra credencial.
   */
  async metodosAtivos(tenantId: string): Promise<MetodoPagamento[] | null> {
    const ativo = await this.leitura.provedorAtivo(tenantId, 'pagamento');
    if (!ativo || !this.fabricas.fabrica(ativo.provedor)) return null;
    const suportados = this.fabricas.metodosSuportados(ativo.provedor);
    return suportados.filter((metodo) => ativo.metodos.includes(metodo));
  }

  async daLoja(tenantId: string, provedor?: string): Promise<ProvedorPagamento | null> {
    return (await this.resolver(tenantId, provedor)).adaptador;
  }

  /** Como `daLoja`, dizendo se faltou a integração (para o cache negativo do webhook). */
  async resolver(tenantId: string, provedor?: string): Promise<ResolucaoProvedor> {
    let integracao: IntegracaoParaAdaptador | null;
    let adaptador: ProvedorPagamento | null;
    try {
      integracao =
        provedor === undefined
          ? await this.leitura.ativa(tenantId, 'pagamento')
          : await this.leitura.doProvedor(tenantId, 'pagamento', provedor);
      if (!integracao) return { adaptador: null, semIntegracao: true };
      // A fábrica também recusa credencial fora do formato do provedor (como ilegível).
      adaptador = this.fabricas.montar(integracao);
    } catch (erro) {
      if (!(erro instanceof CredenciaisIlegiveisError)) throw erro;
      this.logger.warn({ provedor: provedor ?? 'ativo' }, 'credencial da integração ilegível');
      return { adaptador: null, semIntegracao: false };
    }
    if (!adaptador) {
      this.logger.warn(
        { provedor: integracao.provedor },
        'integração de pagamento com provedor indisponível neste ambiente',
      );
      return { adaptador: null, semIntegracao: false };
    }
    return { adaptador, semIntegracao: false };
  }
}
