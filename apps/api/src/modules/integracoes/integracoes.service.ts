import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  conectarFreteSchema,
  conectarIntegracaoSchema,
  METODOS_PAGAMENTO,
  type AcaoHistoricoLoja,
  type AlterarMetodosIntegracao,
  type AmbienteIntegracao,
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
import { freteLoja, integracoesLoja } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { ValidacaoZod } from '../../infra/validacao/zod.pipe.js';
import { FabricasFrete } from '../frete/fabricas-frete.js';
import { FabricasPagamento } from '../pagamentos/fabricas-pagamento.js';
import { AusenciaIntegracao } from './ausencia-integracao.js';
import { cifrarCredenciais } from './credenciais.js';
import type { CredenciaisPreparadas, RegistroFabricas } from './registro-fabricas.js';

type LinhaIntegracao = typeof integracoesLoja.$inferSelect;

/** Evento do outbox que pede ao worker o teste de conexão (só ids e a marca da versão da linha). */
export const EVENTO_TESTE_SOLICITADO = 'integracao.teste_solicitado';

const validarConexao = {
  pagamento: new ValidacaoZod(conectarIntegracaoSchema),
  frete: new ValidacaoZod(conectarFreteSchema),
};

const MENSAGENS: Record<IntegracaoConflito['motivo'], string> = {
  conexao_nao_testada: 'Teste a conexão com sucesso antes de ativar.',
  remetente_incompleto: 'Preencha os dados de envio da loja antes de ativar.',
  cotacao_indisponivel: 'Este provedor de frete ainda não pode ser ativado.',
  reautorizar: 'A autorização não vale mais. Conecte de novo.',
  em_andamento: 'Outra alteração desta integração terminou antes. Recarregue a página.',
};

const conflito = (motivo: IntegracaoConflito['motivo']) =>
  new ConflictException({ mensagem: MENSAGENS[motivo], motivo });

const naoEncontrada = () => new NotFoundException({ mensagem: 'Integração não encontrada.' });

/**
 * Integrações da loja no painel (etapa 5, fatia 1; decisão 0008): conectar, testar (pela fila),
 * ativar e desativar os provedores de pagamento e de frete (fatia 8a; decisão 0009). Só o dono
 * (`integracoes.gerir`). As credenciais entram cifradas e nunca saem: nem em resposta, nem em evento, nem na auditoria.
 */
@Injectable()
export class IntegracoesService {
  private readonly registros: Readonly<Record<CategoriaIntegracao, RegistroFabricas>>;

  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
    private readonly fabricas: FabricasPagamento,
    private readonly fabricasFrete: FabricasFrete,
    @Inject(COFRE_SEGREDOS) private readonly cofre: CofreSegredos,
    private readonly limites: LimitesService,
    private readonly ausencia: AusenciaIntegracao,
  ) {
    this.registros = { pagamento: fabricas, frete: fabricasFrete };
  }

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
      provedoresFrete: this.fabricasFrete.disponiveis(),
    };
  }

  /**
   * Conecta o provedor ou troca as credenciais. Credenciais novas voltam a `nao_testada` e
   * desativam a integração (precisa testar e ativar de novo). Sem mudança (o falso, que não tem
   * credencial, conectado de novo): devolve o estado, sem escrever.
   */
  async conectar(
    categoria: CategoriaIntegracao,
    provedor: string,
    corpo: ConectarIntegracaoCorpo,
  ): Promise<IntegracaoResposta> {
    const fabrica = this.registros[categoria].fabrica(provedor);
    if (!fabrica) throw naoEncontrada();
    const entrada = validarConexao[categoria].transform({ provedor, ...corpo });
    if (fabrica.ambientePermitido?.(entrada.ambiente) === false) {
      throw new BadRequestException({
        mensagem: 'Este ambiente do provedor não está disponível aqui.',
        motivo: 'ambiente_indisponivel',
      });
    }
    const credenciais: Readonly<Record<string, unknown>> = entrada.credenciais;
    // Por provedor: o Asaas acrescenta o token do webhook e dá o fim da chave como dica.
    const preparadas =
      Object.keys(credenciais).length === 0
        ? null
        : (fabrica.prepararCredenciais?.(credenciais) ?? { guardar: credenciais, dica: null });
    return this.gravarConexao(categoria, entrada.provedor, entrada.ambiente, preparadas, null);
  }

  /**
   * Tokens de uma autorização (OAuth) concluída: como trocar as credenciais, volta a `nao_testada`
   * e desativa a integração.
   */
  gravarAutorizacao(
    categoria: CategoriaIntegracao,
    provedor: string,
    ambiente: AmbienteIntegracao,
    credenciais: Readonly<Record<string, unknown>>,
    expiraEm: Date,
  ): Promise<IntegracaoResposta> {
    const preparadas = { guardar: credenciais, dica: null };
    return this.gravarConexao(categoria, provedor, ambiente, preparadas, expiraEm);
  }

  private async gravarConexao(
    categoria: CategoriaIntegracao,
    provedor: string,
    ambiente: AmbienteIntegracao,
    preparadas: CredenciaisPreparadas | null,
    credencialExpiraEm: Date | null,
  ): Promise<IntegracaoResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const dono = { tenantId, categoria, provedor };
    const cifradas = preparadas ? cifrarCredenciais(this.cofre, dono, preparadas.guardar) : null;

    try {
      const resposta = await this.banco.transacao(async (tx) => {
        const atual = await this.travar(tx, dono);
        if (atual && atual.ambiente === ambiente && !cifradas && !atual.credenciaisCifradas) {
          return this.paraResposta(atual);
        }
        const valores = {
          ambiente,
          credenciaisCifradas: cifradas,
          credencialDica: preparadas?.dica ?? null,
          credencialExpiraEm,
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
              .values({ ...dono, ...valores })
              .returning();
        await this.auditar(tx, tenantId, 'integracao.conectada', linha!, {
          ambiente,
          ...(atual?.ativa ? { status_anterior: 'ativa' } : {}),
        });
        return this.paraResposta(linha!);
      });
      // Depois do commit: o webhook do provedor deixa de responder 404 pelo cache negativo.
      if (categoria === 'pagamento') await this.ausencia.limpar(tenantId, provedor);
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
  async testar(categoria: CategoriaIntegracao, provedor: string): Promise<IntegracaoResposta> {
    // Provedor que não vale neste ambiente (o falso em produção): como se não existisse.
    if (!this.registros[categoria].fabrica(provedor)) throw naoEncontrada();
    const tenantId = this.contexto.tenantIdObrigatorio();
    await this.limites.testeDeIntegracao(tenantId, categoria, provedor);
    return this.banco.transacao(async (tx) => {
      const atual = await this.travar(tx, { tenantId, categoria, provedor });
      // Sem credencial (desconectada) num provedor que a exige: não há o que testar.
      if (
        !atual ||
        (!atual.credenciaisCifradas && !this.registros[categoria].semCredenciais(provedor))
      ) {
        throw naoEncontrada();
      }
      // O token de acesso pode valer mais uns dias: um teste `ok` esconderia o aviso do lojista.
      if (atual.erroCodigo === 'reautorizar') throw conflito('reautorizar');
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
  async ativar(categoria: CategoriaIntegracao, provedor: string): Promise<IntegracaoResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    try {
      return await this.banco.transacao(async (tx) => {
        // Trava todas da categoria: duas ativações ao mesmo tempo ficam em fila.
        const linhas = await tx
          .select()
          .from(integracoesLoja)
          .where(
            and(eq(integracoesLoja.tenantId, tenantId), eq(integracoesLoja.categoria, categoria)),
          )
          .orderBy(asc(integracoesLoja.id))
          .for('update');
        const alvo = linhas.find((linha) => linha.provedor === provedor);
        // Provedor que não vale neste ambiente (o falso em produção): como se não existisse.
        if (!alvo || !this.registros[categoria].fabrica(provedor)) throw naoEncontrada();
        if (alvo.ativa) return this.paraResposta(alvo);
        // Nesta ordem: o lojista resolve um passo de cada vez (testar, preencher, esperar a 8c).
        if (alvo.statusConexao !== 'ok') throw conflito('conexao_nao_testada');
        if (categoria === 'frete') {
          const fabrica = this.fabricasFrete.fabrica(provedor);
          // O PUT /painel/frete só grava o remetente completo: basta a linha existir.
          if (fabrica?.exigeRemetente && !(await this.temRemetente(tx, tenantId))) {
            throw conflito('remetente_incompleto');
          }
          // O checkout pararia: o adaptador ainda não cota (até a fatia 8c).
          if (!fabrica?.cotacaoDisponivel) throw conflito('cotacao_indisponivel');
        }

        const anteriores = await tx
          .update(integracoesLoja)
          .set({ ativa: false })
          .where(
            and(
              eq(integracoesLoja.tenantId, tenantId),
              eq(integracoesLoja.categoria, categoria),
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
      const atual = await this.travar(tx, { tenantId, categoria: 'pagamento', provedor });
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

  /** Desativa: o checkout passa a responder 409 (pagamento ou frete indisponível). Idempotente. */
  async desativar(categoria: CategoriaIntegracao, provedor: string): Promise<IntegracaoResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    return this.banco.transacao(async (tx) => {
      const atual = await this.travar(tx, { tenantId, categoria, provedor });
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

  /**
   * Desconecta (etapa 5, fatia 8b): apaga os tokens, o vencimento e a dica, e desativa. A linha fica
   * (a tabela não permite DELETE) e volta a "não conectada". Não depende da fábrica: funciona mesmo
   * com o provedor indisponível neste ambiente. Idempotente. Não revoga nada no provedor.
   */
  async desconectar(categoria: CategoriaIntegracao, provedor: string): Promise<IntegracaoResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    return this.banco.transacao(async (tx) => {
      const atual = await this.travar(tx, { tenantId, categoria, provedor });
      if (!atual) throw naoEncontrada();
      if (!atual.credenciaisCifradas && !atual.credencialExpiraEm && !atual.ativa) {
        return this.paraResposta(atual);
      }
      // Uma renovação em andamento não grava depois disto: ela só escreve se a credencial é a lida.
      const [linha] = await tx
        .update(integracoesLoja)
        .set({
          credenciaisCifradas: null,
          credencialExpiraEm: null,
          credencialDica: null,
          ativa: false,
          statusConexao: 'nao_testada',
          erroCodigo: null,
          testadaEm: null,
        })
        .where(and(eq(integracoesLoja.tenantId, tenantId), eq(integracoesLoja.id, atual.id)))
        .returning();
      await this.auditar(tx, tenantId, 'integracao.desconectada', linha!, {
        ...(atual.ativa ? { status_anterior: 'ativa' } : {}),
      });
      return this.paraResposta(linha!);
    });
  }

  private async temRemetente(tx: Transacao, tenantId: string): Promise<boolean> {
    const [linha] = await tx
      .select({ tenantId: freteLoja.tenantId })
      .from(freteLoja)
      .where(eq(freteLoja.tenantId, tenantId));
    return linha !== undefined;
  }

  private async travar(
    tx: Transacao,
    alvo: { tenantId: string; categoria: CategoriaIntegracao; provedor: string },
  ): Promise<LinhaIntegracao | undefined> {
    const [linha] = await tx
      .select()
      .from(integracoesLoja)
      .where(
        and(
          eq(integracoesLoja.tenantId, alvo.tenantId),
          eq(integracoesLoja.categoria, alvo.categoria),
          eq(integracoesLoja.provedor, alvo.provedor),
        ),
      )
      .for('update');
    return linha;
  }

  /** Só categoria, provedor e ambiente: nunca credencial nem dica. */
  private auditar(
    tx: Transacao,
    tenantId: string,
    acao: AcaoHistoricoLoja,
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
    const categoria = linha.categoria as CategoriaIntegracao;
    const comum = {
      provedor: linha.provedor,
      ambiente: linha.ambiente as IntegracaoResposta['ambiente'],
      configurada:
        linha.credenciaisCifradas !== null ||
        this.registros[categoria].semCredenciais(linha.provedor),
      credencialDica: linha.credencialDica,
      ativa: linha.ativa,
      statusConexao: linha.statusConexao as IntegracaoResposta['statusConexao'],
      erroCodigo: linha.erroCodigo,
      testadaEm: linha.testadaEm?.toISOString() ?? null,
      atualizadaEm: linha.updatedAt.toISOString(),
    };
    if (categoria === 'frete') return { categoria, ...comum };
    return {
      categoria,
      ...comum,
      metodos: linha.metodos as MetodoPagamento[],
      metodosSuportados: [...this.fabricas.metodosSuportados(linha.provedor)],
    };
  }
}
