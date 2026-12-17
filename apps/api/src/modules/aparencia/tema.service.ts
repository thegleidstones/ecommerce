import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  imagensDoTema,
  removerImagens,
  TEMA_PADRAO,
  type ListarVersoesTemaConsulta,
  type ListaVersoesTemaResposta,
  type PublicarTemaEntrada,
  type RestaurarVersaoTemaEntrada,
  type RestaurarVersaoTemaResposta,
  type SalvarRascunhoTemaEntrada,
  type Tema,
  type TemaPainelResposta,
  type VersaoTemaResposta,
} from '@ecommerce/contratos';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { autorDoContexto, registrarAuditoriaLoja } from '../../infra/auditoria/auditoria.js';
import { BancoLoja, type Transacao } from '../../infra/banco/banco-loja.service.js';
import { violouUnicidade } from '../../infra/banco/erros.js';
import { gravarEventoOutbox } from '../../infra/banco/outbox.js';
import { imagensLoja, temasLoja, temasLojaVersoes } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { lerTemaGravado } from './tema.leitura.js';

type LinhaTema = typeof temasLoja.$inferSelect;

const EDITADO_POR_OUTRO = {
  mensagem: 'O tema foi alterado por outra pessoa. Recarregue a página antes de continuar.',
};

const VERSAO_FORMATO_ANTIGO = {
  mensagem: 'Esta versão está num formato antigo e não pode ser aberta nem restaurada.',
};

/**
 * Tema da loja (fase 1): rascunho com controle de revisão, publicação com histórico imutável,
 * evento `tema.publicado` no outbox (a loja revalida o cache, etapa 4b) e auditoria.
 */
@Injectable()
export class TemaService {
  private readonly logger = new Logger(TemaService.name);

  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
  ) {}

  async ler(): Promise<TemaPainelResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const [linha] = await this.banco.transacao((tx) =>
      tx.select().from(temasLoja).where(eq(temasLoja.tenantId, tenantId)),
    );
    return this.paraResposta(linha);
  }

  async salvarRascunho(entrada: SalvarRascunhoTemaEntrada): Promise<TemaPainelResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    try {
      return await this.banco.transacao(async (tx) => {
        const atual = await this.travar(tx, tenantId);
        if (entrada.revisao !== (atual?.revisao ?? 0)) {
          throw new ConflictException(EDITADO_POR_OUTRO);
        }
        await this.conferirImagens(tx, entrada.tema, false);
        const [linha] = atual
          ? await tx
              .update(temasLoja)
              .set({ rascunho: entrada.tema, revisao: atual.revisao + 1 })
              .where(eq(temasLoja.tenantId, tenantId))
              .returning()
          : await tx.insert(temasLoja).values({ tenantId, rascunho: entrada.tema }).returning();
        // Sem o conteúdo: só que o rascunho mudou e em qual revisão.
        await registrarAuditoriaLoja(tx, autorDoContexto(this.contexto.atual()), tenantId, {
          acao: 'tema.rascunho_salvo',
          alvo: 'tema',
          dados: { revisao: linha!.revisao },
        });
        return this.paraResposta(linha);
      });
    } catch (erro) {
      // Dois primeiros salvamentos ao mesmo tempo: o segundo perde, como na revisão divergente.
      if (violouUnicidade(erro, 'temas_loja_pkey')) throw new ConflictException(EDITADO_POR_OUTRO);
      throw erro;
    }
  }

  /** Publicar a mesma revisão de novo é idempotente: devolve o estado sem criar versão. */
  async publicar(entrada: PublicarTemaEntrada): Promise<TemaPainelResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    return this.banco.transacao(async (tx) => {
      const atual = await this.travar(tx, tenantId);
      if (!atual) {
        throw new UnprocessableEntityException({ mensagem: 'Salve o tema antes de publicar.' });
      }
      if (entrada.revisao !== atual.revisao) throw new ConflictException(EDITADO_POR_OUTRO);
      if (atual.revisaoPublicada === atual.revisao) return this.paraResposta(atual);

      const tema = lerTemaGravado(atual.rascunho);
      if (!tema) {
        throw new UnprocessableEntityException({
          mensagem: 'O rascunho está num formato antigo. Salve-o de novo antes de publicar.',
        });
      }
      await this.conferirImagens(tx, tema, true);

      const versao = atual.versao + 1;
      const [publicado] = await tx
        .update(temasLoja)
        .set({ publicado: tema, versao, revisaoPublicada: atual.revisao, publicadoEm: sql`now()` })
        .where(eq(temasLoja.tenantId, tenantId))
        .returning();
      // Quem publicou fica na auditoria (abaixo), não no histórico imutável.
      await tx.insert(temasLojaVersoes).values({
        tenantId,
        versao,
        tema,
        publicadoEm: publicado!.publicadoEm!,
      });
      await gravarEventoOutbox(tx, {
        tenantId,
        tipo: 'tema.publicado',
        agregadoId: tenantId,
        dados: { versao },
        chaveIdempotencia: `tema.publicado:${versao}`,
      });
      await registrarAuditoriaLoja(tx, autorDoContexto(this.contexto.atual()), tenantId, {
        acao: 'tema.publicado',
        alvo: `tema:v${versao}`,
        dados: { versao },
      });
      return this.paraResposta(publicado);
    });
  }

  // ----------------------------------------------------------------- histórico (4c, fatia 3)

  /** Publicações da loja, da mais nova para a mais antiga. Sem trava: só leitura. */
  async listarVersoes(consulta: ListarVersoesTemaConsulta): Promise<ListaVersoesTemaResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const { linhas, versaoAtual, disponiveis } = await this.banco.transacao(async (tx) => {
      const linhas = await tx
        .select({
          versao: temasLojaVersoes.versao,
          tema: temasLojaVersoes.tema,
          publicadoEm: temasLojaVersoes.publicadoEm,
          total: sql<number>`(count(*) over ())::int`,
        })
        .from(temasLojaVersoes)
        .where(eq(temasLojaVersoes.tenantId, tenantId))
        .orderBy(desc(temasLojaVersoes.versao))
        .limit(consulta.porPagina)
        .offset((consulta.pagina - 1) * consulta.porPagina);
      const [atual] = await tx
        .select({ versao: temasLoja.versao })
        .from(temasLoja)
        .where(eq(temasLoja.tenantId, tenantId));
      // Uma consulta só para as imagens de todas as versões da página.
      const ids = [
        ...new Set(
          linhas.flatMap((l) => {
            const tema = lerTemaGravado(l.tema);
            return tema ? imagensDoTema(tema) : [];
          }),
        ),
      ];
      const disponiveis = await this.imagensDisponiveis(tx, ids, false);
      return { linhas, versaoAtual: atual?.versao ?? 0, disponiveis };
    });

    return {
      itens: linhas.map((l) => this.resumoDaVersao(l, versaoAtual, disponiveis)),
      total: linhas[0]?.total ?? 0,
      pagina: consulta.pagina,
      porPagina: consulta.porPagina,
    };
  }

  /** Uma publicação com o tema, para pré-visualizar. Inexistente ou de outra loja: 404. */
  async lerVersao(versao: number): Promise<VersaoTemaResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const { linha, versaoAtual, disponiveis } = await this.banco.transacao(async (tx) => {
      const linha = await this.versaoGravada(tx, tenantId, versao);
      const [atual] = await tx
        .select({ versao: temasLoja.versao })
        .from(temasLoja)
        .where(eq(temasLoja.tenantId, tenantId));
      const tema = lerTemaGravado(linha.tema);
      const disponiveis = await this.imagensDisponiveis(tx, tema ? imagensDoTema(tema) : [], false);
      return { linha, versaoAtual: atual?.versao ?? 0, disponiveis };
    });
    const tema = lerTemaGravado(linha.tema);
    if (!tema) throw new UnprocessableEntityException(VERSAO_FORMATO_ANTIGO);
    return { ...this.resumoDaVersao(linha, versaoAtual, disponiveis), tema };
  }

  /**
   * Copia uma publicação para o rascunho (nova revisão). A vitrine só muda ao publicar. Imagem
   * excluída sai do tema (logo null, banner removido) e a resposta conta o que saiu.
   */
  async restaurarVersao(
    versao: number,
    entrada: RestaurarVersaoTemaEntrada,
  ): Promise<RestaurarVersaoTemaResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    return this.banco.transacao(async (tx) => {
      // Mesma ordem de travas do salvar (tema e depois imagens): sem deadlock com a exclusão.
      const atual = await this.travar(tx, tenantId);
      // A versão antes da revisão: inexistente é 404 mesmo com a revisão desatualizada.
      const linha = await this.versaoGravada(tx, tenantId, versao);
      // Toda versão tem a linha do tema (chave estrangeira): sem ela, não há o que restaurar.
      if (!atual) throw new NotFoundException();
      if (entrada.revisao !== atual.revisao) throw new ConflictException(EDITADO_POR_OUTRO);
      const gravado = lerTemaGravado(linha.tema);
      if (!gravado) throw new UnprocessableEntityException(VERSAO_FORMATO_ANTIGO);

      const disponiveis = await this.imagensDisponiveis(tx, imagensDoTema(gravado), true);
      const { tema, removidas } = removerImagens(gravado, disponiveis);
      const [restaurado] = await tx
        .update(temasLoja)
        .set({ rascunho: tema, revisao: atual.revisao + 1 })
        .where(eq(temasLoja.tenantId, tenantId))
        .returning();
      // Sem o conteúdo, como no salvar.
      await registrarAuditoriaLoja(tx, autorDoContexto(this.contexto.atual()), tenantId, {
        acao: 'tema.versao_restaurada',
        alvo: `tema:v${versao}`,
        dados: {
          versao,
          revisao: restaurado!.revisao,
          logo_removido: removidas.logo,
          banners_removidos: removidas.banners,
        },
      });
      return { ...this.paraResposta(restaurado), imagensRemovidas: removidas };
    });
  }

  /** Filtra pela loja além do RLS (defesa em profundidade). Ausente: 404. */
  private async versaoGravada(tx: Transacao, tenantId: string, versao: number) {
    const [linha] = await tx
      .select({
        versao: temasLojaVersoes.versao,
        tema: temasLojaVersoes.tema,
        publicadoEm: temasLojaVersoes.publicadoEm,
      })
      .from(temasLojaVersoes)
      .where(and(eq(temasLojaVersoes.tenantId, tenantId), eq(temasLojaVersoes.versao, versao)));
    if (!linha) throw new NotFoundException();
    return linha;
  }

  private resumoDaVersao(
    linha: { versao: number; tema: unknown; publicadoEm: Date },
    versaoAtual: number,
    disponiveis: ReadonlySet<string>,
  ) {
    const tema = lerTemaGravado(linha.tema);
    return {
      versao: linha.versao,
      publicadoEm: linha.publicadoEm.toISOString(),
      atual: linha.versao === versaoAtual,
      imagensIndisponiveis: tema
        ? imagensDoTema(tema).filter((id) => !disponiveis.has(id)).length
        : 0,
      valida: tema !== null,
    };
  }

  /**
   * Ids, entre os pedidos, de imagens da loja que não foram excluídas (qualquer status). Com
   * `travar`, FOR SHARE: uma exclusão ou troca simultânea (ImagensLojaService) espera esta
   * transação, ou esta espera aquela e já vê a imagem excluída.
   */
  private async imagensDisponiveis(
    tx: Transacao,
    ids: string[],
    travar: boolean,
  ): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const linhas = await this.consultaImagens(tx, ids, travar);
    return new Set(linhas.map((l) => l.id));
  }

  private consultaImagens(tx: Transacao, ids: string[], travar: boolean) {
    const consulta = tx
      .select({ id: imagensLoja.id, status: imagensLoja.status, larguras: imagensLoja.larguras })
      .from(imagensLoja)
      .where(
        and(
          inArray(imagensLoja.id, ids),
          eq(imagensLoja.tenantId, this.contexto.tenantIdObrigatorio()),
          isNull(imagensLoja.excluidoEm),
        ),
      );
    return travar ? consulta.for('share') : consulta;
  }

  /** Filtra pela loja além do RLS (defesa em profundidade). */
  private async travar(tx: Transacao, tenantId: string): Promise<LinhaTema | undefined> {
    const [linha] = await tx
      .select()
      .from(temasLoja)
      .where(eq(temasLoja.tenantId, tenantId))
      .for('update');
    return linha;
  }

  /**
   * Imagens do tema são da loja (o RLS esconde as das outras) e não foram excluídas. Para publicar,
   * também precisam estar prontas e com as versões geradas (senão a vitrine as descartaria).
   */
  private async conferirImagens(tx: Transacao, tema: Tema, exigirProntas: boolean): Promise<void> {
    const ids = imagensDoTema(tema);
    if (ids.length === 0) return;
    // FOR SHARE (ver imagensDisponiveis).
    const linhas = await this.consultaImagens(tx, ids, true);
    if (linhas.length !== ids.length) {
      throw new UnprocessableEntityException({ mensagem: 'Imagem do tema não encontrada.' });
    }
    if (exigirProntas && linhas.some((l) => l.status !== 'pronta' || l.larguras.length === 0)) {
      throw new UnprocessableEntityException({
        mensagem: 'Há imagens do tema ainda em processamento (ou com falha). Aguarde ou troque-as.',
      });
    }
  }

  private paraResposta(linha: LinhaTema | undefined): TemaPainelResposta {
    if (!linha) {
      return {
        rascunho: TEMA_PADRAO,
        revisao: 0,
        publicado: null,
        versao: 0,
        publicadoEm: null,
        alteracoesPendentes: false,
      };
    }
    const rascunho = lerTemaGravado(linha.rascunho);
    const publicado = linha.publicado === null ? null : lerTemaGravado(linha.publicado);
    if (!rascunho || (linha.publicado !== null && !publicado)) {
      // Sem conteúdo no log: só que o formato gravado não passa mais no schema.
      this.logger.warn({ tenantId: linha.tenantId }, 'tema gravado fora do schema atual');
    }
    return {
      rascunho: rascunho ?? publicado ?? TEMA_PADRAO,
      revisao: linha.revisao,
      publicado,
      versao: linha.versao,
      publicadoEm: linha.publicadoEm?.toISOString() ?? null,
      alteracoesPendentes: linha.revisaoPublicada !== linha.revisao,
    };
  }
}
