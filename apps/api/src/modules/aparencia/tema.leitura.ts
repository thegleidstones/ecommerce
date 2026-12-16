import {
  imagensDoTema,
  TEMA_PADRAO,
  temaSchema,
  type ImagemTemaVitrine,
  type Tema,
  type TemaVitrine,
} from '@ecommerce/contratos';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { versoesPublicasLoja } from '../../infra/armazenamento/caminhos.js';
import type { Transacao } from '../../infra/banco/banco-loja.service.js';
import { imagensLoja } from '../../infra/banco/schema/index.js';

/*
 * Leitura do tema gravado. O JSON é validado de novo ao ler: o banco não garante o formato, e um
 * tema que não passa mais no schema (formato antigo, por exemplo) nunca chega ao CSS da loja.
 */

/** Tema validado, ou null se o JSON gravado não passar no temaSchema. */
export function lerTemaGravado(valor: unknown): Tema | null {
  const resultado = temaSchema.safeParse(valor);
  return resultado.success ? resultado.data : null;
}

/** Versões públicas das imagens prontas (e não excluídas) da loja da transação, por id. */
async function imagensProntas(
  tx: Transacao,
  ids: string[],
  baseUrl: string | undefined,
): Promise<Map<string, ImagemTemaVitrine>> {
  const mapa = new Map<string, ImagemTemaVitrine>();
  if (ids.length === 0) return mapa;
  const linhas = await tx
    .select()
    .from(imagensLoja)
    .where(
      and(
        inArray(imagensLoja.id, ids),
        eq(imagensLoja.status, 'pronta'),
        isNull(imagensLoja.excluidoEm),
      ),
    );
  for (const linha of linhas) {
    const versoes = versoesPublicasLoja(
      baseUrl,
      { tenantId: linha.tenantId, imagemId: linha.id, versao: linha.versao },
      linha.larguras,
    );
    if (versoes.length > 0) mapa.set(linha.id, { versoes });
  }
  return mapa;
}

/**
 * Tema publicado como a vitrine recebe. Sem tema publicado (ou com um inválido), o padrão.
 * Imagem que deixou de estar pronta: logo vira null e o banner some.
 */
export async function temaParaVitrine(
  tx: Transacao,
  tema: Tema | null,
  versao: number,
  baseUrlImagens: string | undefined,
): Promise<TemaVitrine> {
  const t = tema ?? TEMA_PADRAO;
  const imagens = await imagensProntas(tx, imagensDoTema(t), baseUrlImagens);
  return {
    esquema: t.esquema,
    cores: t.cores,
    fonteTitulos: t.fonteTitulos,
    fonteTexto: t.fonteTexto,
    raioBorda: t.raioBorda,
    cabecalho: t.cabecalho,
    rodape: t.rodape,
    versao: tema ? versao : 0,
    logo: t.logoImagemId ? (imagens.get(t.logoImagemId) ?? null) : null,
    banners: t.banners.flatMap((banner) => {
      const imagem = imagens.get(banner.imagemId);
      if (!imagem) return [];
      const { titulo, subtitulo, textoAlternativo, link } = banner;
      return [{ titulo, subtitulo, textoAlternativo, link, imagem }];
    }),
  };
}
