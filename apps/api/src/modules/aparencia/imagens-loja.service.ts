import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  type AcaoHistoricoLoja,
  imagensDoTema,
  LIMITE_IMAGENS_APARENCIA,
  type EnvioImagemResposta,
  type ImagemAparenciaResposta,
  type ListaImagensAparenciaResposta,
  type SolicitarEnvioImagemAparenciaEntrada,
} from '@ecommerce/contratos';
import type { Queue } from 'bullmq';
import { and, count, desc, eq, isNull, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { ARMAZENAMENTO, type Armazenamento } from '../../infra/armazenamento/armazenamento.js';
import { caminhoOriginalLoja } from '../../infra/armazenamento/caminhos.js';
import { autorDoContexto, registrarAuditoriaLoja } from '../../infra/auditoria/auditoria.js';
import { BancoLoja, type Transacao } from '../../infra/banco/banco-loja.service.js';
import { imagensLoja, temasLoja } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import {
  FILA_IMAGENS,
  idJobImagem,
  type DadosJobImagem,
  type TipoJobImagem,
} from '../../infra/filas/filas.js';
import { limitarPorMinuto } from '../../infra/redis/limite-por-minuto.js';
import { REDIS } from '../../infra/redis/redis.module.js';
import { paraImagemAparencia, refImagemLoja } from './imagens-loja.leitura.js';
import { lerTemaGravado } from './tema.leitura.js';

/** Validade da URL de envio. */
const VALIDADE_ENVIO_SEG = 300;
/** Envio não confirmado neste prazo é descartado (job "expirar-loja"). */
const PRAZO_CONFIRMACAO_MS = 60 * 60_000;
/** Pedidos de envio e de confirmação por loja por minuto (chaves próprias, fora das do produto). */
const LIMITE_ENVIOS_POR_MINUTO = 30;
const LIMITE_CONFIRMACOES_POR_MINUTO = 60;
/** Segunda limpeza depois de apagar: cobre um PUT feito com a URL ainda válida. */
const ATRASO_LIMPEZA_FINAL_MS = (VALIDADE_ENVIO_SEG + 60) * 1000;

type LinhaImagemLoja = typeof imagensLoja.$inferSelect;

/**
 * Imagens da aparência (logo e banners do tema; decisão 0007, fatia 2). Mesmo fluxo das imagens do
 * produto (decisão 0004): PUT assinado direto ao armazenamento, confirmação, e o worker gera as
 * versões WebP (ImagensLojaProcessamentoService). Imagem usada pelo tema não sai nem é trocada
 * por baixo dele (409).
 */
@Injectable()
export class ImagensLojaService {
  private readonly logger = new Logger(ImagensLojaService.name);

  constructor(
    private readonly banco: BancoLoja,
    private readonly contexto: ContextoRequisicao,
    @Inject(CONFIGURACAO) private readonly config: Configuracao,
    @Inject(ARMAZENAMENTO) private readonly armazenamento: Armazenamento | null,
    @Inject(FILA_IMAGENS) private readonly fila: Queue,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  private exigirArmazenamento(): Armazenamento {
    if (!this.armazenamento) {
      throw new ServiceUnavailableException({ mensagem: 'Envio de imagens indisponível.' });
    }
    return this.armazenamento;
  }

  async listar(): Promise<ListaImagensAparenciaResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const linhas = await this.banco.transacao((tx) =>
      tx
        .select()
        .from(imagensLoja)
        // A loja explícita além do RLS (defesa em profundidade).
        .where(and(eq(imagensLoja.tenantId, tenantId), isNull(imagensLoja.excluidoEm)))
        .orderBy(desc(imagensLoja.createdAt), desc(imagensLoja.id)),
    );
    return { itens: linhas.map((l) => paraImagemAparencia(l, this.config.IMAGENS_URL_PUBLICA)) };
  }

  async solicitarEnvio(
    entrada: SolicitarEnvioImagemAparenciaEntrada,
  ): Promise<EnvioImagemResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    this.exigirArmazenamento();
    await limitarPorMinuto(this.redis, tenantId, 'imagens-loja-envio', LIMITE_ENVIOS_POR_MINUTO);
    const imagem = await this.banco.transacao(async (tx) => {
      // Trava da loja nesta transação: dois envios simultâneos não passam do limite.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`imagens_loja:${tenantId}`}, 0))`,
      );
      const [{ total } = { total: 0 }] = await tx
        .select({ total: count() })
        .from(imagensLoja)
        .where(and(eq(imagensLoja.tenantId, tenantId), isNull(imagensLoja.excluidoEm)));
      if (total >= LIMITE_IMAGENS_APARENCIA) {
        throw new UnprocessableEntityException({
          mensagem: `No máximo ${LIMITE_IMAGENS_APARENCIA} imagens na aparência da loja. Apague as que não usa.`,
        });
      }
      const [criada] = await tx
        .insert(imagensLoja)
        .values({ tenantId, tipoOriginal: entrada.tipo, tamanhoBytes: entrada.tamanhoBytes })
        .returning();
      await this.auditar(tx, 'aparencia.imagem_enviada', criada!);
      return criada!;
    });
    return this.assinarEnvio(imagem);
  }

  /**
   * Troca o arquivo: nova versão (novo nome, cache novo). Recusada (409) se a imagem está no tema
   * publicado: a vitrine ficaria sem ela até o processamento terminar (ou para sempre, se falhar).
   * Para trocar uma imagem publicada, envia-se outra e troca-se no tema.
   */
  async substituir(
    imagemId: string,
    entrada: SolicitarEnvioImagemAparenciaEntrada,
  ): Promise<EnvioImagemResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    this.exigirArmazenamento();
    await limitarPorMinuto(this.redis, tenantId, 'imagens-loja-envio', LIMITE_ENVIOS_POR_MINUTO);
    const imagem = await this.banco.transacao(async (tx) => {
      await this.travar(tx, tenantId, imagemId);
      const uso = await this.usoNoTema(tx, tenantId, imagemId);
      if (uso.publicado) {
        throw new ConflictException({
          mensagem: 'Esta imagem está no tema publicado. Envie uma imagem nova e troque-a no tema.',
        });
      }
      const [alterada] = await tx
        .update(imagensLoja)
        .set({
          versao: sql`${imagensLoja.versao} + 1`,
          status: 'enviando',
          tipoOriginal: entrada.tipo,
          tamanhoBytes: entrada.tamanhoBytes,
          larguras: [],
        })
        .where(and(eq(imagensLoja.id, imagemId), eq(imagensLoja.tenantId, tenantId)))
        .returning();
      await this.auditar(tx, 'aparencia.imagem_trocada', alterada!);
      return alterada!;
    });
    return this.assinarEnvio(imagem);
  }

  /**
   * Confere o arquivo enviado (existe, tamanho e tipo declarados) e põe na fila. Idempotente:
   * confirmar de novo uma imagem em processamento só reenfileira (o id do job evita duplicar).
   */
  async confirmar(imagemId: string): Promise<ImagemAparenciaResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    await limitarPorMinuto(
      this.redis,
      tenantId,
      'imagens-loja-confirmar',
      LIMITE_CONFIRMACOES_POR_MINUTO,
    );
    const lida = await this.banco.transacao(async (tx) => {
      const [linha] = await tx.select().from(imagensLoja).where(this.daLoja(tenantId, imagemId));
      if (!linha) throw new NotFoundException();
      return linha;
    });
    if (lida.status === 'pronta' || lida.status === 'processando') {
      if (lida.status === 'processando') await this.enfileirar('processar-loja', this.dados(lida));
      return paraImagemAparencia(lida, this.config.IMAGENS_URL_PUBLICA);
    }
    if (lida.status === 'falhou') {
      throw new ConflictException({ mensagem: 'A imagem falhou: envie o arquivo de novo.' });
    }

    // HEAD fora da transação: o armazenamento lento não prende conexão do banco nem trava a linha.
    const armazenamento = this.exigirArmazenamento();
    const caminho = caminhoOriginalLoja(refImagemLoja(lida));
    const meta = await armazenamento.metadados(caminho);
    if (!meta) {
      throw new UnprocessableEntityException({ mensagem: 'O arquivo ainda não foi enviado.' });
    }
    const confere = meta.tamanho === lida.tamanhoBytes && meta.tipo === lida.tipoOriginal;

    // Só muda se ainda estiver na mesma versão, esperando o envio.
    const alterada = await this.banco.transacao(async (tx) => {
      const [linha] = await tx
        .update(imagensLoja)
        .set({ status: confere ? 'processando' : 'falhou' })
        .where(
          and(
            this.daLoja(tenantId, imagemId),
            eq(imagensLoja.versao, lida.versao),
            eq(imagensLoja.status, 'enviando'),
          ),
        )
        .returning();
      return linha;
    });
    if (!alterada) {
      // Outra requisição mudou a imagem no meio: devolve o estado atual.
      const [atual] = await this.banco.transacao((tx) =>
        tx.select().from(imagensLoja).where(this.daLoja(tenantId, imagemId)),
      );
      if (!atual) throw new NotFoundException();
      return paraImagemAparencia(atual, this.config.IMAGENS_URL_PUBLICA);
    }
    if (!confere) {
      await armazenamento.apagar([caminho]);
      throw new UnprocessableEntityException({
        mensagem: 'O arquivo enviado não corresponde ao declarado.',
      });
    }
    // Depois do COMMIT: o worker só vê a imagem já em "processando".
    await this.enfileirar('processar-loja', this.dados(alterada));
    return paraImagemAparencia(alterada, this.config.IMAGENS_URL_PUBLICA);
  }

  /**
   * Exclusão lógica; os arquivos (todas as versões) são apagados pelo worker. Imagem usada pelo
   * rascunho ou pelo tema publicado: 409 (o histórico de publicações não bloqueia).
   */
  async apagar(imagemId: string): Promise<void> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const apagada = await this.banco.transacao(async (tx) => {
      await this.travar(tx, tenantId, imagemId);
      const uso = await this.usoNoTema(tx, tenantId, imagemId);
      if (uso.rascunho || uso.publicado) {
        throw new ConflictException({
          mensagem: 'Esta imagem está em uso no tema. Tire-a do tema antes de apagar.',
        });
      }
      const [linha] = await tx
        .update(imagensLoja)
        .set({ excluidoEm: sql`now()` })
        .where(and(eq(imagensLoja.id, imagemId), eq(imagensLoja.tenantId, tenantId)))
        .returning();
      await this.auditar(tx, 'aparencia.imagem_excluida', linha!);
      return linha!;
    });
    await this.enfileirar('apagar-loja', this.dados(apagada));
    await this.enfileirar('apagar-loja', this.dados(apagada), ATRASO_LIMPEZA_FINAL_MS, 'final');
  }

  // ---------------------------------------------------------------- apoio

  /**
   * Onde o tema usa a imagem. Chamado com a imagem já travada (FOR UPDATE): salvar e publicar o
   * tema conferem as imagens com FOR SHARE, então ou esperam esta transação (e veem a imagem
   * excluída) ou terminam antes, e esta leitura (nova instrução, READ COMMITTED) já vê o tema que
   * gravaram. Sem FOR UPDATE em temas_loja aqui: não há linha a travar antes do primeiro rascunho, e
   * a ordem inversa da do salvar (tema → imagens) poderia travar as duas transações.
   */
  private async usoNoTema(
    tx: Transacao,
    tenantId: string,
    imagemId: string,
  ): Promise<{ rascunho: boolean; publicado: boolean }> {
    const [tema] = await tx
      .select({ rascunho: temasLoja.rascunho, publicado: temasLoja.publicado })
      .from(temasLoja)
      .where(eq(temasLoja.tenantId, tenantId));
    if (!tema) return { rascunho: false, publicado: false };
    return {
      rascunho: temaUsaImagem(tema.rascunho, imagemId),
      publicado: tema.publicado !== null && temaUsaImagem(tema.publicado, imagemId),
    };
  }

  private async assinarEnvio(imagem: LinhaImagemLoja): Promise<EnvioImagemResposta> {
    const envio = await this.exigirArmazenamento().urlEnvio(
      caminhoOriginalLoja(refImagemLoja(imagem)),
      imagem.tipoOriginal,
      imagem.tamanhoBytes,
      VALIDADE_ENVIO_SEG,
    );
    try {
      await this.enfileirar('expirar-loja', this.dados(imagem), PRAZO_CONFIRMACAO_MS);
    } catch {
      // Sem o job de expirar, a imagem ficaria "enviando" para sempre (e contando no limite).
      await this.banco.transacao((tx) =>
        tx
          .update(imagensLoja)
          .set({ status: 'falhou' })
          .where(
            and(this.daLoja(imagem.tenantId, imagem.id), eq(imagensLoja.versao, imagem.versao)),
          ),
      );
      throw new ServiceUnavailableException({ mensagem: 'Envio de imagens indisponível.' });
    }
    return {
      imagemId: imagem.id,
      metodo: 'PUT',
      url: envio.url,
      cabecalhos: envio.cabecalhos,
      expiraEm: envio.expiraEm.toISOString(),
    };
  }

  private async enfileirar(
    tipo: TipoJobImagem,
    dados: DadosJobImagem,
    atraso = 0,
    sufixo?: string,
  ) {
    const jobId = sufixo ? `${idJobImagem(tipo, dados)}_${sufixo}` : idJobImagem(tipo, dados);
    await this.fila.add(tipo, dados, { jobId, delay: atraso });
    this.logger.log(
      { imagem_id: dados.imagemId, versao: dados.versao, job: tipo },
      'imagem da loja na fila',
    );
  }

  private daLoja(tenantId: string, imagemId: string) {
    return and(
      eq(imagensLoja.id, imagemId),
      eq(imagensLoja.tenantId, tenantId),
      isNull(imagensLoja.excluidoEm),
    );
  }

  private async travar(
    tx: Transacao,
    tenantId: string,
    imagemId: string,
  ): Promise<LinhaImagemLoja> {
    const [imagem] = await tx
      .select()
      .from(imagensLoja)
      .where(this.daLoja(tenantId, imagemId))
      .for('update');
    if (!imagem) throw new NotFoundException();
    return imagem;
  }

  private async auditar(
    tx: Transacao,
    acao: AcaoHistoricoLoja,
    imagem: LinhaImagemLoja,
  ): Promise<void> {
    await registrarAuditoriaLoja(tx, autorDoContexto(this.contexto.atual()), imagem.tenantId, {
      acao,
      alvo: `imagem_loja:${imagem.id}`,
      dados: { versao: imagem.versao },
    });
  }

  private dados(imagem: LinhaImagemLoja): DadosJobImagem {
    return { tenantId: imagem.tenantId, imagemId: imagem.id, versao: imagem.versao };
  }
}

/**
 * O tema gravado referencia a imagem? Tema fora do schema atual (formato antigo): procura o id no
 * JSON, para nunca liberar a exclusão de uma imagem que ele ainda possa usar.
 */
function temaUsaImagem(gravado: unknown, imagemId: string): boolean {
  const tema = lerTemaGravado(gravado);
  if (tema) return imagensDoTema(tema).includes(imagemId);
  return JSON.stringify(gravado ?? null).includes(imagemId);
}
