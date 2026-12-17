import type { ImagemAparenciaResposta } from '@ecommerce/contratos';
import { versoesPublicasLoja, type RefImagemLoja } from '../../infra/armazenamento/caminhos.js';
import type { imagensLoja } from '../../infra/banco/schema/index.js';

type LinhaImagemLoja = typeof imagensLoja.$inferSelect;

/** Referência para os caminhos no armazenamento: sempre a partir da linha lida (sob RLS). */
export function refImagemLoja(imagem: LinhaImagemLoja): RefImagemLoja {
  return { tenantId: imagem.tenantId, imagemId: imagem.id, versao: imagem.versao };
}

export function paraImagemAparencia(
  linha: LinhaImagemLoja,
  baseUrl: string | undefined,
): ImagemAparenciaResposta {
  return {
    id: linha.id,
    status: linha.status,
    versoes:
      linha.status === 'pronta'
        ? versoesPublicasLoja(baseUrl, refImagemLoja(linha), linha.larguras)
        : [],
    criadoEm: linha.createdAt.toISOString(),
  };
}
