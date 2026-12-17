import {
  ConflictException,
  Injectable,
  Logger,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  imagensDoTema,
  TEMA_PADRAO,
  type PublicarTemaEntrada,
  type SalvarRascunhoTemaEntrada,
  type Tema,
  type TemaPainelResposta,
} from '@ecommerce/contratos';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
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
    const tenantId = this.contexto.tenantIdObrigatorio();
    const ids = imagensDoTema(tema);
    if (ids.length === 0) return;
    const linhas = await tx
      .select({ id: imagensLoja.id, status: imagensLoja.status, larguras: imagensLoja.larguras })
      .from(imagensLoja)
      .where(
        and(
          inArray(imagensLoja.id, ids),
          eq(imagensLoja.tenantId, tenantId),
          isNull(imagensLoja.excluidoEm),
        ),
      )
      // FOR SHARE: uma exclusão ou troca simultânea (ImagensLojaService) espera esta transação, ou
      // esta espera aquela e já vê a imagem excluída.
      .for('share');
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
