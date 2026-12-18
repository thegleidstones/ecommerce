import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  conectarIntegracaoSchema,
  METODOS_PAGAMENTO,
  type AlterarMetodosIntegracao,
  type CategoriaIntegracao,
  type MetodoPagamento,
  type ConectarIntegracaoCorpo,
  type IntegracaoConflito,
  type IntegracaoResposta,
  type ListaIntegracoesResposta,
} from '@ecommerce/contratos';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { autorDoContexto, registrarAuditoriaLoja } from '../../infra/auditoria/auditoria.js';
import { COFRE_SEGREDOS, type CofreSegredos } from '../../infra/auth/cofre-segredos.js';
import { LimitesService } from '../../infra/auth/limites.service.js';
import { BancoLoja, type Transacao } from '../../infra/banco/banco-loja.service.js';
import { violouUnicidade } from '../../infra/banco/erros.js';
import { gravarEventoOutbox } from '../../infra/banco/outbox.js';
import { integracoesLoja } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { FabricasPagamento } from '../pagamentos/fabricas-pagamento.js';
import { AusenciaIntegracao } from './ausencia-integracao.js';
import { cifrarCredenciais } from './credenciais.js';

type LinhaIntegracao = typeof integracoesLoja.$inferSelect;

/** Evento do outbox que pede ao worker o teste de conexão (só ids e a marca da versão da linha). */
export const EVENTO_TESTE_SOLICITADO = 'integracao.teste_solicitado';

const CATEGORIA: CategoriaIntegracao = 'pagamento';
const validarConexao = new ValidacaoZod(conectarIntegracaoSchema);

const MENSAGENS: Record<IntegracaoConflito['motivo'], string> = {
  conexao_nao_testada: 'Teste a conexão com sucesso antes de ativar.',
  em_andamento: 'Outra alteração desta integração terminou antes. Recarregue a página.',
};

const conflito = (motivo: IntegracaoConflito['motivo']) =>
  new ConflictException({ mensagem: MENSAGENS[motivo], motivo });

const naoEncontrada = () => new NotFoundException({ mensagem: 'Integração não encontrada.' });

/**
 * Integrações da loja no painel (etapa 5, fatia 1; decisão 0008): conectar, testar (pela fila),
 * ativar e desativar o provedor de pagamento. Só o dono (`integracoes.gerir`). As credenciais
 * entram cifradas e nunca saem: nem em resposta, nem em evento, nem na auditoria.
 */
@Injectable()
export class IntegracoesService {
  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
    private readonly fabricas: FabricasPagamento,
    @Inject(COFRE_SEGREDOS) private readonly cofre: CofreSegredos,
    private readonly limites: LimitesService,
    private readonly ausencia: AusenciaIntegracao,
  ) {}

  async listar(): Promise<ListaIntegracoesResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const linhas = await this.banco.transacao((tx) =>
      tx
        .select()
        .from(integracoesLoja)
        .where(eq(integracoesLoja.tenantId, tenantId))
        .orderBy(asc(integracoesLoja.categoria), asc(integracoesLoja.provedor)),
    );
    return {
      integracoes: linhas.map((linha) => this.paraResposta(linha)),
      provedoresPagamento: this.fabricas.disponiveis(),
    };
  }

  /**
   * Conecta o provedor ou troca as credenciais. Credenciais novas voltam a `nao_testada` e
   * desativam a integração (precisa testar e ativar de novo). Sem mudança (o falso, que não tem
   * credencial, conectado de novo): devolve o estado, sem escrever.
   */
  async conectar(provedor: string, corpo: ConectarIntegracaoCorpo): Promise<IntegracaoResposta> {
    const fabrica = this.fabricas.fabrica(provedor);
    if (!fabrica) throw naoEncontrada();
    const entrada = validarConexao.transform({ provedor, ...corpo });
    if (fabrica.ambientePermitido?.(entrada.ambiente) === false) {
      throw new BadRequestException({
        mensagem: 'Este ambiente do provedor não está disponível aqui.',
        motivo: 'ambiente_indisponivel',
      });
    }
    const tenantId = this.contexto.tenantIdObrigatorio();
    const dono = { tenantId, categoria: CATEGORIA, provedor: entrada.provedor };
    const credenciais: Readonly<Record<string, unknown>> = entrada.credenciais;
    // Por provedor: o Asaas acrescenta o token do webhook e dá o fim da chave como dica.
    const preparadas =
      Object.keys(credenciais).length === 0
        ? null
        : (fabrica.prepararCredenciais?.(credenciais) ?? { guardar: credenciais, dica: null });
    const cifradas = preparadas ? cifrarCredenciais(this.cofre, dono, preparadas.guardar) : null;
    const credencialDica = preparadas?.dica ?? null;

    try {
      const resposta = await this.banco.transacao(async (tx) => {
        const atual = await this.travar(tx, tenantId, entrada.provedor);
        if (
          atual &&
          atual.ambiente === entrada.ambiente &&
          !cifradas &&
          !atual.credenciaisCifradas
        ) {
          return this.paraResposta(atual);
        }
        const valores = {
          ambiente: entrada.ambiente,
          credenciaisCifradas: cifradas,
          credencialDica,
          ativa: false,
          statusConexao: 'nao_testada',
          erroCodigo: null,
          testadaEm: null,
        };
        const [linha] = atual
          ? await tx
              .update(integracoesLoja)
              .set(valores)
              .where(and(eq(integracoesLoja.tenantId, tenantId), eq(integracoesLoja.id, atual.id)))
              .returning()
          : await tx
              .insert(integracoesLoja)
              .values({ tenantId, categoria: CATEGORIA, provedor: entrada.provedor, ...valores })
              .returning();
        await this.auditar(tx, tenantId, 'integracao.conectada', linha!, {
          ambiente: entrada.ambiente,
          ...(atual?.ativa ? { status_anterior: 'ativa' } : {}),
        });
        return this.paraResposta(linha!);
      });
      // Depois do commit: o webhook do provedor deixa de responder 404 pelo cache negativo.
      await this.ausencia.limpar(tenantId, entrada.provedor);
      return resposta;
    } catch (erro) {
      // Primeira conexão do mesmo provedor em duas requisições ao mesmo tempo.
      if (violouUnicidade(erro, 'integracoes_loja_provedor_key')) throw conflito('em_andamento');
      throw erro;
    }
  }

  /**
   * Pede o teste de conexão (terceiro só em fila): grava o pedido e o evento no outbox na mesma
   * transação. Fora de uma integração ativa, o status volta a `nao_testada` até o worker responder;
   * na ativa, o status anterior fica até o resultado (não some do checkout por um teste).
   * Teto por loja e provedor antes da transação (429): cada teste é uma chamada ao provedor.
   */
  async testar(provedor: string): Promise<IntegracaoResposta> {
    // Provedor que não vale neste ambiente (o falso em produção): como se não existisse.
    if (!this.fabricas.fabrica(provedor)) throw naoEncontrada();
    const tenantId = this.contexto.tenantIdObrigatorio();
    await this.limites.testeDeIntegracao(tenantId, provedor);
    return this.banco.transacao(async (tx) => {
      const atual = await this.travar(tx, tenantId, provedor);
      if (!atual) throw naoEncontrada();
      const [linha] = await tx
        .update(integracoesLoja)
        .set(
          atual.ativa
            ? { statusConexao: atual.statusConexao }
            : { statusConexao: 'nao_testada', erroCodigo: null },
        )
        .where(and(eq(integracoesLoja.tenantId, tenantId), eq(integracoesLoja.id, atual.id)))
        .returning({
          id: integracoesLoja.id,
          // Texto exato (microssegundos) da versão da linha: o consumidor só grava se nada mudou.
          marca: sql<string>`${integracoesLoja.updatedAt}::text`,
        });
      await gravarEventoOutbox(tx, {
        tenantId,
        tipo: EVENTO_TESTE_SOLICITADO,
        agregadoId: atual.id,
        dados: { integracaoId: atual.id, marca: linha!.marca },
        chaveIdempotencia: `${EVENTO_TESTE_SOLICITADO}:${atual.id}:${linha!.marca}`,
      });
      await this.auditar(tx, tenantId, 'integracao.teste_solicitado', atual);
      const [relida] = await tx
        .select()
        .from(integracoesLoja)
        .where(and(eq(integracoesLoja.tenantId, tenantId), eq(integracoesLoja.id, atual.id)));
      return this.paraResposta(relida!);
    });
  }

  /** Ativa o provedor (exige o último teste com sucesso) e desativa o anterior, na mesma transação. */
  async ativar(provedor: string): Promise<IntegracaoResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    try {
      return await this.banco.transacao(async (tx) => {
        // Trava todas da categoria: duas ativações ao mesmo tempo ficam em fila.
        const linhas = await tx
          .select()
          .from(integracoesLoja)
          .where(
            and(eq(integracoesLoja.tenantId, tenantId), eq(integracoesLoja.categoria, CATEGORIA)),
          )
          .orderBy(asc(integracoesLoja.id))
          .for('update');
        const alvo = linhas.find((linha) => linha.provedor === provedor);
        // Provedor que não vale neste ambiente (o falso em produção): como se não existisse.
        if (!alvo || !this.fabricas.fabrica(provedor)) throw naoEncontrada();
        if (alvo.ativa) return this.paraResposta(alvo);
        if (alvo.statusConexao !== 'ok') throw conflito('conexao_nao_testada');

        const anteriores = await tx
          .update(integracoesLoja)
          .set({ ativa: false })
          .where(
            and(
              eq(integracoesLoja.tenantId, tenantId),
              eq(integracoesLoja.categoria, CATEGORIA),
              eq(integracoesLoja.ativa, true),
              ne(integracoesLoja.id, alvo.id),
            ),
          )
          .returning();
        for (const anterior of anteriores) {
          await this.auditar(tx, tenantId, 'integracao.desativada', anterior);
        }
        const [ativada] = await tx
          .update(integracoesLoja)
          .set({ ativa: true })
          .where(and(eq(integracoesLoja.tenantId, tenantId), eq(integracoesLoja.id, alvo.id)))
          .returning();
        await this.auditar(tx, tenantId, 'integracao.ativada', ativada!);
        return this.paraResposta(ativada!);
      });
    } catch (erro) {
      if (violouUnicidade(erro, 'integracoes_loja_ativa_key')) throw conflito('em_andamento');
      throw erro;
    }
  }

  /**
   * Formas de pagamento aceitas (etapa 5, fatia 4a). Cada uma precisa ser suportada pelo provedor
   * (senão, 400). Não exige novo teste de conexão nem muda o estado da integração. Gravadas na ordem
   * de METODOS_PAGAMENTO (o CHECK do banco exige). Sem mudança: devolve o estado, sem escrever.
   */
  async alterarMetodos(
    provedor: string,
    { metodos }: AlterarMetodosIntegracao,
  ): Promise<IntegracaoResposta> {
    // Provedor que não vale neste ambiente (o falso em produção): como se não existisse.
    if (!this.fabricas.fabrica(provedor)) throw naoEncontrada();
    const suportados = this.fabricas.metodosSuportados(provedor);
    if (metodos.some((metodo) => !suportados.includes(metodo))) {
      throw new BadRequestException({
        mensagem: 'Este provedor não aceita uma das formas de pagamento escolhidas.',
        motivo: 'metodo_nao_suportado',
      });
    }
    const ordenados: MetodoPagamento[] = METODOS_PAGAMENTO.filter((m) => metodos.includes(m));
    const tenantId = this.contexto.tenantIdObrigatorio();
    return this.banco.transacao(async (tx) => {
      const atual = await this.travar(tx, tenantId, provedor);
      if (!atual) throw naoEncontrada();
      if (atual.metodos.join(',') === ordenados.join(',')) return this.paraResposta(atual);
      const [linha] = await tx
        .update(integracoesLoja)
        .set({ metodos: ordenados })
        .where(and(eq(integracoesLoja.tenantId, tenantId), eq(integracoesLoja.id, atual.id)))
        .returning();
      await this.auditar(tx, tenantId, 'integracao.metodos_alterados', linha!, {
        metodos: ordenados,
      });
      return this.paraResposta(linha!);
    });
  }

  /** Desativa: o checkout passa a responder 409 pagamento_indisponivel. Idempotente. */
  async desativar(provedor: string): Promise<IntegracaoResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    return this.banco.transacao(async (tx) => {
      const atual = await this.travar(tx, tenantId, provedor);
      if (!atual) throw naoEncontrada();
      if (!atual.ativa) return this.paraResposta(atual);
      const [linha] = await tx
        .update(integracoesLoja)
        .set({ ativa: false })
        .where(and(eq(integracoesLoja.tenantId, tenantId), eq(integracoesLoja.id, atual.id)))
        .returning();
      await this.auditar(tx, tenantId, 'integracao.desativada', linha!);
      return this.paraResposta(linha!);
    });
  }

  private async travar(
    tx: Transacao,
    tenantId: string,
    provedor: string,
  ): Promise<LinhaIntegracao | undefined> {
    const [linha] = await tx
      .select()
      .from(integracoesLoja)
      .where(
        and(
          eq(integracoesLoja.tenantId, tenantId),
          eq(integracoesLoja.categoria, CATEGORIA),
          eq(integracoesLoja.provedor, provedor),
        ),
      )
      .for('update');
    return linha;
  }

  /** Só categoria, provedor e ambiente: nunca credencial nem dica. */
  private auditar(
    tx: Transacao,
    tenantId: string,
    acao: string,
    linha: Pick<LinhaIntegracao, 'id' | 'categoria' | 'provedor'>,
    extras: Record<string, string | string[]> = {},
  ): Promise<void> {
    return registrarAuditoriaLoja(tx, autorDoContexto(this.contexto.atual()), tenantId, {
      acao,
      alvo: `integracao:${linha.id}`,
      dados: { categoria: linha.categoria, provedor: linha.provedor, ...extras },
    });
  }

  private paraResposta(linha: LinhaIntegracao): IntegracaoResposta {
    return {
      categoria: linha.categoria as CategoriaIntegracao,
      provedor: linha.provedor,
      ambiente: linha.ambiente as IntegracaoResposta['ambiente'],
      configurada:
        linha.credenciaisCifradas !== null || this.fabricas.semCredenciais(linha.provedor),
      credencialDica: linha.credencialDica,
      ativa: linha.ativa,
      metodos: linha.metodos as MetodoPagamento[],
      metodosSuportados: [...this.fabricas.metodosSuportados(linha.provedor)],
      statusConexao: linha.statusConexao as IntegracaoResposta['statusConexao'],
      erroCodigo: linha.erroCodigo,
      testadaEm: linha.testadaEm?.toISOString() ?? null,
      atualizadaEm: linha.updatedAt.toISOString(),
    };
  }
}
