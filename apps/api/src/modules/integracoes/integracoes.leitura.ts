import { Inject, Injectable } from '@nestjs/common';
import type { AmbienteIntegracao, CategoriaIntegracao } from '@ecommerce/contratos';
import { and, eq } from 'drizzle-orm';
import { COFRE_SEGREDOS, type CofreSegredos } from '../../infra/auth/cofre-segredos.js';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { integracoesLoja } from '../../infra/banco/schema/index.js';
import { decifrarCredenciais } from './credenciais.js';

/** Integração lida para montar um adaptador. As credenciais só existem em memória, decifradas. */
export interface IntegracaoParaAdaptador {
  id: string;
  tenantId: string;
  categoria: CategoriaIntegracao;
  provedor: string;
  ambiente: AmbienteIntegracao;
  ativa: boolean;
  /** null para provedor sem credencial (o falso). Nunca em log, evento ou resposta. */
  credenciais: Record<string, unknown> | null;
  atualizadoEm: Date;
}

/**
 * Leitura das integrações da loja para quem monta adaptadores (pagamentos, e o teste de conexão).
 * Lê sob RLS, numa transação curta da loja (quem chama nunca está com transação aberta: o adaptador
 * chama o provedor fora dela).
 */
@Injectable()
export class IntegracoesLeitura {
  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
    @Inject(COFRE_SEGREDOS) private readonly cofre: CofreSegredos,
  ) {}

  /**
   * Provedor e formas de pagamento aceitas da integração ativa da categoria, sem decifrar nada
   * (checkout), ou null.
   */
  async provedorAtivo(
    tenantId: string,
    categoria: CategoriaIntegracao,
  ): Promise<{ provedor: string; metodos: string[] } | null> {
    this.conferirLoja(tenantId);
    const [linha] = await this.banco.transacao((tx) =>
      tx
        .select({ provedor: integracoesLoja.provedor, metodos: integracoesLoja.metodos })
        .from(integracoesLoja)
        .where(
          and(
            eq(integracoesLoja.tenantId, tenantId),
            eq(integracoesLoja.categoria, categoria),
            eq(integracoesLoja.ativa, true),
          ),
        ),
    );
    return linha ?? null;
  }

  /** A integração ativa da categoria, ou null. */
  ativa(tenantId: string, categoria: CategoriaIntegracao): Promise<IntegracaoParaAdaptador | null> {
    return this.ler(tenantId, categoria, { ativa: true });
  }

  /** A integração com o provedor (ativa ou não: cobranças antigas, webhook, reconsulta), ou null. */
  doProvedor(
    tenantId: string,
    categoria: CategoriaIntegracao,
    provedor: string,
  ): Promise<IntegracaoParaAdaptador | null> {
    return this.ler(tenantId, categoria, { provedor });
  }

  private async ler(
    tenantId: string,
    categoria: CategoriaIntegracao,
    filtro: { ativa: true } | { provedor: string },
  ): Promise<IntegracaoParaAdaptador | null> {
    this.conferirLoja(tenantId);
    const [linha] = await this.banco.transacao((tx) =>
      tx
        .select()
        .from(integracoesLoja)
        .where(
          and(
            eq(integracoesLoja.tenantId, tenantId),
            eq(integracoesLoja.categoria, categoria),
            'ativa' in filtro
              ? eq(integracoesLoja.ativa, true)
              : eq(integracoesLoja.provedor, filtro.provedor),
          ),
        ),
    );
    if (!linha) return null;
    const dono = { tenantId, categoria, provedor: linha.provedor };
    return {
      id: linha.id,
      tenantId,
      categoria,
      provedor: linha.provedor,
      ambiente: linha.ambiente as AmbienteIntegracao,
      ativa: linha.ativa,
      credenciais: linha.credenciaisCifradas
        ? decifrarCredenciais(this.cofre, dono, linha.credenciaisCifradas)
        : null,
      atualizadoEm: linha.updatedAt,
    };
  }

  /** A transação usa a loja do contexto: outra loja no parâmetro é erro de programação, não "sem integração". */
  private conferirLoja(tenantId: string): void {
    if (tenantId !== this.contexto.tenantIdObrigatorio()) {
      throw new Error('Loja do parâmetro diferente da loja do contexto.');
    }
  }
}
