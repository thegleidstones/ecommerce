import { Injectable, Logger } from '@nestjs/common';
import type { CategoriaIntegracao } from '@ecommerce/contratos';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { autorDoContexto, registrarAuditoriaLoja } from '../../infra/auditoria/auditoria.js';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { integracoesLoja } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import type { ConsumidorEvento } from '../../infra/eventos/consumidores.js';
import type { DadosJobEvento } from '../../infra/filas/filas.js';
import { FabricasFrete } from '../frete/fabricas-frete.js';
import { FabricasPagamento } from '../pagamentos/fabricas-pagamento.js';
import { AusenciaIntegracao } from './ausencia-integracao.js';
import { CredenciaisIlegiveisError } from './credenciais.js';
import { ErroProvedorIntegracao } from './erro-provedor.js';
import { IntegracoesLeitura } from './integracoes.leitura.js';
import { EVENTO_TESTE_SOLICITADO } from './integracoes.service.js';
import type { RegistroFabricas } from './registro-fabricas.js';

const dadosTesteSchema = z.object({ integracaoId: z.uuid(), marca: z.string().min(1).max(64) });

/** Código gravado em erro_codigo e na auditoria: só identificador curto, nunca texto do provedor. */
const CODIGO = /^[a-z][a-z0-9_]{0,39}$/;

export type DesfechoTeste = 'ignorado' | 'ok' | 'falhou';

/**
 * Teste de conexão de uma integração (`integracao.teste_solicitado`; etapa 5, decisão 0008).
 * Guardado pelo estado: se a linha mudou depois do pedido (outra credencial, outro teste), ignora.
 *   1. Relê a integração e confere a marca (updated_at do pedido de teste).
 *   2. Fora de transação, monta o adaptador e chama testarConexao no provedor.
 *   3. Grava `ok` ou `falhou` (com o código normalizado) só se a marca ainda é a mesma.
 * Erro não normalizado (rede, banco) sobe e a fila repete.
 */
@Injectable()
export class TesteConexaoConsumidor implements ConsumidorEvento {
  readonly nome = 'teste-conexao';
  readonly tipos: readonly string[] = [EVENTO_TESTE_SOLICITADO];
  private readonly logger = new Logger(TesteConexaoConsumidor.name);
  private readonly registros: Readonly<Record<CategoriaIntegracao, RegistroFabricas>>;

  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
    private readonly leitura: IntegracoesLeitura,
    pagamento: FabricasPagamento,
    frete: FabricasFrete,
    private readonly ausencia: AusenciaIntegracao,
  ) {
    this.registros = { pagamento, frete };
  }

  async tratar(evento: DadosJobEvento): Promise<void> {
    await this.testar(evento);
  }

  /** Igual a tratar, devolvendo o desfecho (testes). */
  async testar(evento: DadosJobEvento): Promise<DesfechoTeste> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const dados = dadosTesteSchema.safeParse(evento.dados);
    if (!dados.success) {
      this.logger.warn({ eventoId: evento.eventoId }, 'pedido de teste de conexão malformado');
      return 'ignorado';
    }
    const { integracaoId, marca } = dados.data;

    const [linha] = await this.banco.transacao((tx) =>
      tx
        .select({ categoria: integracoesLoja.categoria, provedor: integracoesLoja.provedor })
        .from(integracoesLoja)
        .where(
          and(
            eq(integracoesLoja.tenantId, tenantId),
            eq(integracoesLoja.id, integracaoId),
            // Comparação como instante (não como texto, que depende do fuso da sessão).
            sql`${integracoesLoja.updatedAt} = ${marca}::timestamptz`,
          ),
        ),
    );
    if (!linha) return 'ignorado';
    const categoria = linha.categoria as CategoriaIntegracao;

    const codigo = await this.chamarProvedor(tenantId, categoria, linha.provedor);
    const status = codigo ? 'falhou' : 'ok';

    const desfecho = await this.banco.transacao(async (tx): Promise<DesfechoTeste> => {
      const [gravada] = await tx
        .update(integracoesLoja)
        .set({ statusConexao: status, erroCodigo: codigo, testadaEm: sql`now()` })
        .where(
          and(
            eq(integracoesLoja.tenantId, tenantId),
            eq(integracoesLoja.id, integracaoId),
            sql`${integracoesLoja.updatedAt} = ${marca}::timestamptz`,
          ),
        )
        .returning({ id: integracoesLoja.id });
      if (!gravada) return 'ignorado';
      await registrarAuditoriaLoja(tx, autorDoContexto(this.contexto.atual()), tenantId, {
        acao: 'integracao.testada',
        alvo: `integracao:${integracaoId}`,
        dados: {
          categoria: linha.categoria,
          provedor: linha.provedor,
          status_novo: status,
          motivo: codigo,
        },
      });
      return status;
    });
    // Cobre o webhook que leu o banco antes do commit da conexão e marcou a ausência depois.
    if (desfecho === 'ok' && categoria === 'pagamento') {
      await this.ausencia.limpar(tenantId, linha.provedor);
    }
    return desfecho;
  }

  /** null se a conexão funcionou; senão, o código normalizado da falha. */
  private async chamarProvedor(
    tenantId: string,
    categoria: CategoriaIntegracao,
    provedor: string,
  ): Promise<string | null> {
    let adaptador;
    try {
      const integracao = await this.leitura.doProvedor(tenantId, categoria, provedor);
      if (!integracao) return 'integracao_inexistente';
      // A fábrica também recusa credencial fora do formato do provedor (como ilegível).
      adaptador = this.registros[categoria].montar(integracao);
    } catch (erro) {
      if (erro instanceof CredenciaisIlegiveisError) return 'credenciais_ilegiveis';
      throw erro;
    }
    if (!adaptador) return 'provedor_indisponivel';
    try {
      await adaptador.testarConexao();
      return null;
    } catch (erro) {
      if (!(erro instanceof ErroProvedorIntegracao)) throw erro;
      const codigo = CODIGO.test(erro.codigo) ? erro.codigo : 'erro_desconhecido';
      this.logger.warn({ categoria, provedor, codigo }, 'teste de conexão falhou');
      return codigo;
    }
  }
}
