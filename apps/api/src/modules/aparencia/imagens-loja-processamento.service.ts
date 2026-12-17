import { Inject, Injectable, Logger } from '@nestjs/common';
import { LARGURAS_IMAGEM, type LarguraImagem } from '@ecommerce/contratos';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { ARMAZENAMENTO, type Armazenamento } from '../../infra/armazenamento/armazenamento.js';
import {
  caminhoDerivadaLoja,
  caminhoOriginalLoja,
  type RefImagemLoja,
} from '../../infra/armazenamento/caminhos.js';
import { gerarDerivadas } from '../../infra/armazenamento/derivadas.js';
import { VERSOES_LIMPAS } from '../../infra/armazenamento/imagens.regras.js';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { imagensLoja } from '../../infra/banco/schema/index.js';
import type { DadosJobImagem } from '../../infra/filas/filas.js';
import { refImagemLoja } from './imagens-loja.leitura.js';

/**
 * Trabalho do worker sobre as imagens da aparência (jobs `*-loja` da fila `imagens`). Igual ao das
 * imagens do produto: sempre dentro de executarJobDaLoja, tudo relido sob RLS, e os caminhos saem
 * da linha lida (nunca dos dados do job).
 */
@Injectable()
export class ImagensLojaProcessamentoService {
  private readonly logger = new Logger(ImagensLojaProcessamentoService.name);

  constructor(
    private readonly banco: BancoLoja,
    @Inject(ARMAZENAMENTO) private readonly armazenamento: Armazenamento | null,
  ) {}

  private exigirArmazenamento(): Armazenamento {
    if (!this.armazenamento) throw new Error('Armazenamento não configurado no worker.');
    return this.armazenamento;
  }

  /** Gera as versões WebP. Arquivo inválido falha sem novas tentativas (UnrecoverableError). */
  async processar(dados: DadosJobImagem): Promise<void> {
    const armazenamento = this.exigirArmazenamento();
    const imagem = await this.atual(dados);
    if (!imagem || imagem.status !== 'processando') return; // já tratada ou trocada
    const ref = refImagemLoja(imagem);

    await gerarDerivadas(armazenamento, caminhoOriginalLoja(ref), imagem.tipoOriginal, (largura) =>
      caminhoDerivadaLoja(ref, largura),
    );

    const pronta = await this.banco.transacao(async (tx) => {
      const [linha] = await tx
        .update(imagensLoja)
        .set({ status: 'pronta', larguras: [...LARGURAS_IMAGEM] })
        .where(
          and(
            eq(imagensLoja.id, imagem.id),
            eq(imagensLoja.versao, imagem.versao),
            eq(imagensLoja.status, 'processando'),
            isNull(imagensLoja.excluidoEm),
          ),
        )
        .returning({ id: imagensLoja.id });
      return Boolean(linha);
    });
    if (!pronta) {
      // Apagada, trocada ou falha no meio do processamento: os arquivos desta versão sobram.
      await armazenamento.apagar(this.caminhosDasVersoes(ref, imagem.versao, 1));
    } else if (imagem.versao > 1) {
      // Versões anteriores não servem mais (nome novo a cada troca).
      await armazenamento.apagar(this.caminhosDasVersoes(ref, imagem.versao - 1));
    }
    this.logger.log(
      { imagem_loja_id: imagem.id, versao: imagem.versao, pronta },
      'imagem da loja processada',
    );
  }

  /** Depois das tentativas: marca a falha (o lojista envia de novo). */
  async marcarFalha(dados: DadosJobImagem): Promise<void> {
    const [falhou] = await this.banco.transacao((tx) =>
      tx
        .update(imagensLoja)
        .set({ status: 'falhou' })
        .where(
          and(
            eq(imagensLoja.id, dados.imagemId),
            eq(imagensLoja.tenantId, dados.tenantId),
            eq(imagensLoja.versao, dados.versao),
            eq(imagensLoja.status, 'processando'),
          ),
        )
        .returning(),
    );
    // Troca que falhou: as versões anteriores não voltam (a imagem fica em "falhou"), então seus
    // arquivos públicos saem já, em vez de esperar a exclusão da imagem.
    if (falhou && falhou.versao > 1) {
      await this.exigirArmazenamento().apagar(
        this.caminhosDasVersoes(refImagemLoja(falhou), falhou.versao - 1),
      );
    }
  }

  /**
   * Envio não confirmado no prazo. Primeira versão: a imagem é removida (exclusão lógica); numa
   * troca, fica como "falhou". O original enviado, se houver, é apagado. Imagem já excluída: só
   * apaga o original desta versão (PUT feito depois do DELETE).
   */
  async expirar(dados: DadosJobImagem): Promise<void> {
    const [imagem] = await this.banco.transacao((tx) =>
      tx
        .select()
        .from(imagensLoja)
        .where(and(eq(imagensLoja.id, dados.imagemId), eq(imagensLoja.tenantId, dados.tenantId))),
    );
    if (!imagem || imagem.versao !== dados.versao) return;
    const original = [caminhoOriginalLoja(refImagemLoja(imagem))];
    if (imagem.excluidoEm) {
      await this.exigirArmazenamento().apagar(original);
      return;
    }
    if (imagem.status !== 'enviando') return;
    const mudou = await this.banco.transacao(async (tx) => {
      const [linha] = await tx
        .update(imagensLoja)
        .set(imagem.versao === 1 ? { excluidoEm: new Date() } : { status: 'falhou' })
        .where(
          and(
            eq(imagensLoja.id, imagem.id),
            eq(imagensLoja.versao, imagem.versao),
            eq(imagensLoja.status, 'enviando'),
            isNull(imagensLoja.excluidoEm),
          ),
        )
        .returning({ id: imagensLoja.id });
      return Boolean(linha);
    });
    // Se uma confirmação chegou no meio, o original é dela: não apaga.
    if (!mudou) return;
    // Numa troca expirada, as versões anteriores também saem (a imagem fica em "falhou").
    const ref = refImagemLoja(imagem);
    await this.exigirArmazenamento().apagar(
      imagem.versao > 1
        ? [...original, ...this.caminhosDasVersoes(ref, imagem.versao - 1)]
        : original,
    );
  }

  /** Imagem excluída: apaga os arquivos de todas as versões. */
  async apagar(dados: DadosJobImagem): Promise<void> {
    const [imagem] = await this.banco.transacao((tx) =>
      tx
        .select()
        .from(imagensLoja)
        .where(
          and(
            eq(imagensLoja.id, dados.imagemId),
            eq(imagensLoja.tenantId, dados.tenantId),
            isNotNull(imagensLoja.excluidoEm),
          ),
        ),
    );
    if (!imagem) return;
    await this.exigirArmazenamento().apagar(
      this.caminhosDasVersoes(refImagemLoja(imagem), imagem.versao),
    );
  }

  private async atual(dados: DadosJobImagem) {
    const [imagem] = await this.banco.transacao((tx) =>
      tx
        .select()
        .from(imagensLoja)
        .where(
          and(
            eq(imagensLoja.id, dados.imagemId),
            eq(imagensLoja.tenantId, dados.tenantId),
            isNull(imagensLoja.excluidoEm),
          ),
        ),
    );
    return imagem && imagem.versao === dados.versao ? imagem : null;
  }

  /** Original e derivadas das `quantas` versões até `ate` (no máximo VERSOES_LIMPAS). */
  private caminhosDasVersoes(ref: RefImagemLoja, ate: number, quantas = VERSOES_LIMPAS): string[] {
    const caminhos: string[] = [];
    const limite = Math.min(quantas, VERSOES_LIMPAS);
    for (let versao = ate; versao >= 1 && versao > ate - limite; versao--) {
      const daVersao = { ...ref, versao };
      caminhos.push(caminhoOriginalLoja(daVersao));
      for (const largura of LARGURAS_IMAGEM as readonly LarguraImagem[]) {
        caminhos.push(caminhoDerivadaLoja(daVersao, largura));
      }
    }
    return caminhos;
  }
}
