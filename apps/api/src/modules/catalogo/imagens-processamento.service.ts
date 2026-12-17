import { Inject, Injectable, Logger } from '@nestjs/common';
import { LARGURAS_IMAGEM, type LarguraImagem } from '@ecommerce/contratos';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { ARMAZENAMENTO, type Armazenamento } from '../../infra/armazenamento/armazenamento.js';
import {
  caminhoDerivada,
  caminhoOriginal,
  type RefImagem,
} from '../../infra/armazenamento/caminhos.js';
import { gerarDerivadas } from '../../infra/armazenamento/derivadas.js';
import { VERSOES_LIMPAS } from '../../infra/armazenamento/imagens.regras.js';
import { BancoLoja } from '../../infra/banco/banco-loja.service.js';
import { imagensProduto } from '../../infra/banco/schema/index.js';
import type { DadosJobImagem } from '../../infra/filas/filas.js';

/**
 * Trabalho do worker sobre as imagens. Sempre chamado dentro de executarJobDaLoja: tudo é relido
 * sob RLS, e os caminhos saem da linha lida (nunca dos dados do job).
 */
@Injectable()
export class ImagensProcessamentoService {
  private readonly logger = new Logger(ImagensProcessamentoService.name);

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
    if (!imagem || imagem.status !== 'processando') return; // já tratada ou trocada: nada a fazer
    const ref = this.ref(imagem);

    await gerarDerivadas(armazenamento, caminhoOriginal(ref), imagem.tipoOriginal, (largura) =>
      caminhoDerivada(ref, largura),
    );

    const pronta = await this.banco.transacao(async (tx) => {
      const [linha] = await tx
        .update(imagensProduto)
        .set({ status: 'pronta', larguras: [...LARGURAS_IMAGEM] })
        .where(
          and(
            eq(imagensProduto.id, imagem.id),
            eq(imagensProduto.versao, imagem.versao),
            eq(imagensProduto.status, 'processando'),
            isNull(imagensProduto.excluidoEm),
          ),
        )
        .returning({ id: imagensProduto.id });
      return Boolean(linha);
    });
    if (!pronta) {
      // Apagada, trocada ou falha no meio do processamento: os arquivos desta versão sobram.
      await armazenamento.apagar(this.caminhosDaVersao(ref));
    } else if (imagem.versao > 1) {
      // Versões anteriores não servem mais (nome novo a cada troca).
      await armazenamento.apagar(this.caminhosDasVersoes(ref, imagem.versao - 1));
    }
    this.logger.log({ imagem_id: imagem.id, versao: imagem.versao, pronta }, 'imagem processada');
  }

  /** Depois das tentativas: marca a falha (o lojista envia de novo). */
  async marcarFalha(dados: DadosJobImagem): Promise<void> {
    await this.banco.transacao((tx) =>
      tx
        .update(imagensProduto)
        .set({ status: 'falhou' })
        .where(
          and(
            eq(imagensProduto.id, dados.imagemId),
            eq(imagensProduto.versao, dados.versao),
            eq(imagensProduto.status, 'processando'),
          ),
        ),
    );
  }

  /**
   * Envio não confirmado no prazo. Primeira versão: a imagem é removida (exclusão lógica); numa
   * troca, a imagem fica como "falhou". O original enviado, se houver, é apagado. Imagem já
   * excluída: só apaga o original desta versão (PUT feito depois do DELETE).
   */
  async expirar(dados: DadosJobImagem): Promise<void> {
    const [imagem] = await this.banco.transacao((tx) =>
      tx.select().from(imagensProduto).where(eq(imagensProduto.id, dados.imagemId)),
    );
    if (!imagem || imagem.versao !== dados.versao) return;
    const original = [caminhoOriginal(this.ref(imagem))];
    if (imagem.excluidoEm) {
      await this.exigirArmazenamento().apagar(original);
      return;
    }
    if (imagem.status !== 'enviando') return;
    const mudou = await this.banco.transacao(async (tx) => {
      const [linha] = await tx
        .update(imagensProduto)
        .set(imagem.versao === 1 ? { excluidoEm: new Date() } : { status: 'falhou' })
        .where(
          and(
            eq(imagensProduto.id, imagem.id),
            eq(imagensProduto.versao, imagem.versao),
            eq(imagensProduto.status, 'enviando'),
            isNull(imagensProduto.excluidoEm),
          ),
        )
        .returning({ id: imagensProduto.id });
      return Boolean(linha);
    });
    // Se uma confirmação chegou no meio, o original é dela: não apaga.
    if (mudou) await this.exigirArmazenamento().apagar(original);
  }

  /** Imagem excluída: apaga os arquivos de todas as versões. */
  async apagar(dados: DadosJobImagem): Promise<void> {
    const [imagem] = await this.banco.transacao((tx) =>
      tx
        .select()
        .from(imagensProduto)
        .where(and(eq(imagensProduto.id, dados.imagemId), isNotNull(imagensProduto.excluidoEm))),
    );
    if (!imagem) return;
    await this.exigirArmazenamento().apagar(
      this.caminhosDasVersoes(this.ref(imagem), imagem.versao),
    );
  }

  private async atual(dados: DadosJobImagem) {
    const [imagem] = await this.banco.transacao((tx) =>
      tx
        .select()
        .from(imagensProduto)
        .where(and(eq(imagensProduto.id, dados.imagemId), isNull(imagensProduto.excluidoEm))),
    );
    return imagem && imagem.versao === dados.versao ? imagem : null;
  }

  private ref(imagem: typeof imagensProduto.$inferSelect): RefImagem {
    return {
      tenantId: imagem.tenantId,
      produtoId: imagem.produtoId,
      imagemId: imagem.id,
      versao: imagem.versao,
    };
  }

  private caminhosDaVersao(ref: RefImagem): string[] {
    return [
      caminhoOriginal(ref),
      ...(LARGURAS_IMAGEM as readonly LarguraImagem[]).map((l) => caminhoDerivada(ref, l)),
    ];
  }

  /** Original e derivadas das versões até `ate` (as mais recentes, no máximo VERSOES_LIMPAS). */
  private caminhosDasVersoes(ref: RefImagem, ate: number): string[] {
    const caminhos: string[] = [];
    for (let versao = ate; versao >= 1 && versao > ate - VERSOES_LIMPAS; versao--) {
      const daVersao = { ...ref, versao };
      caminhos.push(caminhoOriginal(daVersao));
      for (const largura of LARGURAS_IMAGEM as readonly LarguraImagem[]) {
        caminhos.push(caminhoDerivada(daVersao, largura));
      }
    }
    return caminhos;
  }
}
