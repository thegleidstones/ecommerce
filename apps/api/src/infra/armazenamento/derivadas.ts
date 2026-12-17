import {
  LARGURAS_IMAGEM,
  TAMANHO_MAXIMO_IMAGEM_BYTES,
  type LarguraImagem,
} from '@ecommerce/contratos';
import { UnrecoverableError } from 'bullmq';
import sharp, { type Metadata } from 'sharp';
import { ArquivoGrandeDemaisError, type Armazenamento } from './armazenamento.js';
import { FORMATO_DO_TIPO, LIMITE_LADO, LIMITE_PIXELS, tipoPelosBytes } from './imagens.regras.js';

// Um processo do worker não acumula memória de imagens nem usa todos os núcleos.
sharp.cache(false);
sharp.concurrency(1);

const CACHE_DERIVADAS = 'public, max-age=31536000, immutable';
/** Tempo máximo de cada etapa do sharp (bombas de CPU, como JPEG progressivo com muitos scans). */
const TEMPO_MAXIMO_SHARP_SEG = 20;

/**
 * Baixa o original, confere bytes, formato e dimensões, e grava as versões WebP (sem metadados)
 * em `caminhoDaLargura(l)`. Usada pelas imagens do produto e da aparência (só no worker).
 * Arquivo inválido lança UnrecoverableError (sem novas tentativas); falha do armazenamento, não.
 */
export async function gerarDerivadas(
  armazenamento: Armazenamento,
  caminhoOriginal: string,
  tipoDeclarado: string,
  caminhoDaLargura: (largura: LarguraImagem) => string,
): Promise<void> {
  let original: Buffer;
  try {
    original = await armazenamento.baixar(caminhoOriginal, TAMANHO_MAXIMO_IMAGEM_BYTES);
  } catch (erro) {
    if (erro instanceof ArquivoGrandeDemaisError)
      throw new UnrecoverableError('arquivo grande demais');
    throw erro;
  }
  const tipo = tipoPelosBytes(original);
  if (!tipo || tipo !== tipoDeclarado) {
    throw new UnrecoverableError('arquivo não é a imagem declarada');
  }
  const opcoes = {
    limitInputPixels: LIMITE_PIXELS,
    failOn: 'error' as const,
    pages: 1,
    sequentialRead: true,
  };
  let meta: Metadata;
  try {
    meta = await sharp(original, opcoes).timeout({ seconds: TEMPO_MAXIMO_SHARP_SEG }).metadata();
  } catch {
    throw new UnrecoverableError('imagem ilegível');
  }
  if (
    meta.format !== FORMATO_DO_TIPO[tipo] ||
    !meta.width ||
    !meta.height ||
    meta.width > LIMITE_LADO ||
    meta.height > LIMITE_LADO
  ) {
    throw new UnrecoverableError('formato ou dimensões fora do permitido');
  }

  for (const largura of LARGURAS_IMAGEM) {
    // Sem withMetadata/keepMetadata: EXIF (e GPS) não passam para as derivadas.
    let webp: Buffer;
    try {
      webp = await sharp(original, opcoes)
        .rotate()
        .resize({ width: largura, withoutEnlargement: true })
        .webp({ quality: 80 })
        .timeout({ seconds: TEMPO_MAXIMO_SHARP_SEG })
        .toBuffer();
    } catch {
      throw new UnrecoverableError('falha ao converter a imagem');
    }
    await armazenamento.gravar(caminhoDaLargura(largura), webp, 'image/webp', CACHE_DERIVADAS);
  }
}
