import {
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type {
  AtualizarImagemEntrada,
  EnvioImagemResposta,
  ImagemResposta,
  SolicitarEnvioImagemEntrada,
} from '@ecommerce/contratos';
import type { Queue } from 'bullmq';
import { and, count, eq, isNull, max, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { ARMAZENAMENTO, type Armazenamento } from '../../infra/armazenamento/armazenamento.js';
import { caminhoOriginal } from '../../infra/armazenamento/caminhos.js';
import { BancoLoja, type Transacao } from '../../infra/banco/banco-loja.service.js';
import { imagensProduto, opcaoValores, produtos } from '../../infra/banco/schema/index.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import {
  FILA_IMAGENS,
  idJobImagem,
  type DadosJobImagem,
  type TipoJobImagem,
} from '../../infra/filas/filas.js';
import { REDIS } from '../../infra/redis/redis.module.js';
import { chaveRedisDaLoja } from '../../infra/redis/chaves.js';
import { paraImagem } from './catalogo.leitura.js';

/** Validade da URL de envio. */
const VALIDADE_ENVIO_SEG = 300;
/** Envio não confirmado neste prazo é descartado (job "expirar", por loja). */
const PRAZO_CONFIRMACAO_MS = 60 * 60_000;
/** Pedidos de envio por loja por minuto. */
const LIMITE_ENVIOS_POR_MINUTO = 60;

type LinhaImagem = typeof imagensProduto.$inferSelect;

/**
 * Imagens do produto: o navegador envia direto ao armazenamento (PUT assinado) e confirma; o worker
 * valida e gera as versões WebP (ImagensProcessamentoService). Seção 8.8 e decisão 0004.
 */
@Injectable()
export class ImagensService {
  private readonly logger = new Logger(ImagensService.name);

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

  async solicitarEnvio(
    produtoId: string,
    entrada: SolicitarEnvioImagemEntrada,
  ): Promise<EnvioImagemResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const imagem = await this.banco.transacao(async (tx) => {
      // Trava o produto: duas requisições simultâneas não passam do limite de imagens.
      const [produto] = await tx
        .select({ id: produtos.id })
        .from(produtos)
        .where(and(eq(produtos.id, produtoId), isNull(produtos.excluidoEm)))
        .for('update');
      if (!produto) throw new NotFoundException();
      this.exigirArmazenamento();
      await this.limitarEnvios(tenantId);
      if (entrada.opcaoValorId) await this.conferirValor(tx, entrada.opcaoValorId);

      const [{ total, ultima } = { total: 0, ultima: null }] = await tx
        .select({ total: count(), ultima: max(imagensProduto.ordem) })
        .from(imagensProduto)
        .where(and(eq(imagensProduto.produtoId, produtoId), isNull(imagensProduto.excluidoEm)));
      if (total >= this.config.LIMITE_IMAGENS_PRODUTO) {
        throw new UnprocessableEntityException({
          mensagem: `No máximo ${this.config.LIMITE_IMAGENS_PRODUTO} imagens por produto.`,
        });
      }
      const [criada] = await tx
        .insert(imagensProduto)
        .values({
          tenantId,
          produtoId,
          opcaoValorId: entrada.opcaoValorId ?? null,
          tipoOriginal: entrada.tipo,
          tamanhoBytes: entrada.tamanhoBytes,
          textoAlternativo: entrada.textoAlternativo ?? null,
          ordem: ultima === null ? 0 : ultima + 1,
        })
        .returning();
      return criada!;
    });
    return this.assinarEnvio(imagem);
  }

  /** Troca o arquivo de uma imagem: nova versão (novo nome, cache novo). */
  async substituir(
    imagemId: string,
    entrada: SolicitarEnvioImagemEntrada,
  ): Promise<EnvioImagemResposta> {
    const tenantId = this.contexto.tenantIdObrigatorio();
    const imagem = await this.banco.transacao(async (tx) => {
      await this.travar(tx, imagemId);
      this.exigirArmazenamento();
      await this.limitarEnvios(tenantId);
      const [alterada] = await tx
        .update(imagensProduto)
        .set({
          versao: sql`${imagensProduto.versao} + 1`,
          status: 'enviando',
          tipoOriginal: entrada.tipo,
          tamanhoBytes: entrada.tamanhoBytes,
          larguras: [],
        })
        .where(eq(imagensProduto.id, imagemId))
        .returning();
      return alterada!;
    });
    return this.assinarEnvio(imagem);
  }

  /**
   * Confere o arquivo enviado (existe, tamanho e tipo declarados) e põe na fila. Idempotente:
   * confirmar de novo uma imagem em processamento só reenfileira (o id do job evita duplicar).
   */
  async confirmar(imagemId: string): Promise<ImagemResposta> {
    const { imagem, recusada } = await this.banco.transacao(async (tx) => {
      const atual = await this.travar(tx, imagemId);
      if (atual.status === 'pronta' || atual.status === 'processando') {
        return { imagem: atual, recusada: false };
      }
      if (atual.status === 'falhou') {
        throw new ConflictException({ mensagem: 'A imagem falhou: envie o arquivo de novo.' });
      }
      const armazenamento = this.exigirArmazenamento();
      const caminho = caminhoOriginal(this.ref(atual));
      const meta = await armazenamento.metadados(caminho);
      if (!meta) {
        throw new UnprocessableEntityException({ mensagem: 'O arquivo ainda não foi enviado.' });
      }
      const confere = meta.tamanho === atual.tamanhoBytes && meta.tipo === atual.tipoOriginal;
      if (!confere) await armazenamento.apagar([caminho]);
      const [alterada] = await tx
        .update(imagensProduto)
        .set({ status: confere ? 'processando' : 'falhou' })
        .where(and(eq(imagensProduto.id, imagemId), eq(imagensProduto.status, 'enviando')))
        .returning();
      return { imagem: alterada!, recusada: !confere };
    });
    if (recusada) {
      throw new UnprocessableEntityException({
        mensagem: 'O arquivo enviado não corresponde ao declarado.',
      });
    }
    // Depois do COMMIT: o worker só vê a imagem já em "processando".
    if (imagem.status === 'processando') await this.enfileirar('processar', this.dados(imagem));
    return paraImagem(imagem, this.config.IMAGENS_URL_PUBLICA);
  }

  async atualizar(imagemId: string, entrada: AtualizarImagemEntrada): Promise<ImagemResposta> {
    return this.banco.transacao(async (tx) => {
      await this.travar(tx, imagemId);
      if (entrada.opcaoValorId) await this.conferirValor(tx, entrada.opcaoValorId);
      const [alterada] = await tx
        .update(imagensProduto)
        .set(entrada)
        .where(eq(imagensProduto.id, imagemId))
        .returning();
      return paraImagem(alterada!, this.config.IMAGENS_URL_PUBLICA);
    });
  }

  /** Exclusão lógica; os arquivos (todas as versões) são apagados pelo worker. */
  async apagar(imagemId: string): Promise<void> {
    const apagada = await this.banco.transacao(async (tx) => {
      await this.travar(tx, imagemId);
      const [linha] = await tx
        .update(imagensProduto)
        .set({ excluidoEm: sql`now()` })
        .where(eq(imagensProduto.id, imagemId))
        .returning();
      return linha!;
    });
    await this.enfileirar('apagar', this.dados(apagada));
  }

  // ---------------------------------------------------------------- apoio

  private async assinarEnvio(imagem: LinhaImagem): Promise<EnvioImagemResposta> {
    const envio = await this.exigirArmazenamento().urlEnvio(
      caminhoOriginal(this.ref(imagem)),
      imagem.tipoOriginal,
      imagem.tamanhoBytes,
      VALIDADE_ENVIO_SEG,
    );
    await this.enfileirar('expirar', this.dados(imagem), PRAZO_CONFIRMACAO_MS);
    return {
      imagemId: imagem.id,
      metodo: 'PUT',
      url: envio.url,
      cabecalhos: envio.cabecalhos,
      expiraEm: envio.expiraEm.toISOString(),
    };
  }

  private async enfileirar(tipo: TipoJobImagem, dados: DadosJobImagem, atraso = 0) {
    await this.fila.add(tipo, dados, { jobId: idJobImagem(tipo, dados), delay: atraso });
    this.logger.log(
      { imagem_id: dados.imagemId, versao: dados.versao, job: tipo },
      'imagem na fila',
    );
  }

  private async travar(tx: Transacao, imagemId: string): Promise<LinhaImagem> {
    const [imagem] = await tx
      .select()
      .from(imagensProduto)
      .where(and(eq(imagensProduto.id, imagemId), isNull(imagensProduto.excluidoEm)))
      .for('update');
    if (!imagem) throw new NotFoundException();
    return imagem;
  }

  private async conferirValor(tx: Transacao, opcaoValorId: string): Promise<void> {
    const [valor] = await tx
      .select({ id: opcaoValores.id })
      .from(opcaoValores)
      .where(eq(opcaoValores.id, opcaoValorId));
    if (!valor) throw new UnprocessableEntityException({ mensagem: 'Cor não encontrada.' });
  }

  /** Limite por loja no Redis (chave com a loja), contra abuso da geração de URLs. */
  private async limitarEnvios(tenantId: string): Promise<void> {
    const minuto = Math.floor(Date.now() / 60_000).toString();
    const chave = chaveRedisDaLoja(tenantId, 'limite', 'imagens-envio', minuto);
    const [[, total]] = (await this.redis.multi().incr(chave).expire(chave, 120).exec()) as [
      [Error | null, number],
    ];
    if (total > LIMITE_ENVIOS_POR_MINUTO) {
      throw new HttpException(
        { mensagem: 'Muitos envios seguidos. Aguarde um minuto.' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private ref(imagem: LinhaImagem) {
    return {
      tenantId: imagem.tenantId,
      produtoId: imagem.produtoId,
      imagemId: imagem.id,
      versao: imagem.versao,
    };
  }

  private dados(imagem: LinhaImagem): DadosJobImagem {
    return { tenantId: imagem.tenantId, imagemId: imagem.id, versao: imagem.versao };
  }
}
