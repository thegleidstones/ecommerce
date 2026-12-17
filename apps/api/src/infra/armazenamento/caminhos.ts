import { LARGURAS_IMAGEM, type LarguraImagem } from '@ecommerce/contratos';

/*
 * Caminhos no armazenamento (R2 em produção, MinIO no compose). Todo caminho:
 *   * começa pela loja (regra inegociável: caminhos no R2 sempre carregam a loja);
 *   * é montado só a partir de UUIDs validados e de um inteiro (barra "..", "/" e afins);
 *   * recebe a loja do CONTEXTO (quem chama passa tenantIdObrigatorio()), nunca da entrada.
 * Originais ficam fora de "publico/": só as derivadas (WebP, sem metadados) são de leitura anônima.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class CaminhoInvalidoError extends Error {
  constructor(campo: string) {
    super(`Segmento inválido no caminho do armazenamento: ${campo}`);
    this.name = 'CaminhoInvalidoError';
  }
}

export interface RefImagem {
  tenantId: string;
  produtoId: string;
  imagemId: string;
  versao: number;
}

function validar(ref: RefImagem): RefImagem {
  for (const campo of ['tenantId', 'produtoId', 'imagemId'] as const) {
    if (!UUID.test(ref[campo])) throw new CaminhoInvalidoError(campo);
  }
  if (!Number.isInteger(ref.versao) || ref.versao < 1) throw new CaminhoInvalidoError('versao');
  return ref;
}

/** Original enviado pelo lojista (privado). A versão entra no nome: reenviar não sobrescreve. */
export function caminhoOriginal(ref: RefImagem): string {
  const { tenantId, produtoId, imagemId, versao } = validar(ref);
  return `originais/lojas/${tenantId}/produtos/${produtoId}/${imagemId}-v${versao}`;
}

/** Derivada em WebP (pública, cache longo: a versão no nome invalida o cache ao trocar). */
export function caminhoDerivada(ref: RefImagem, largura: LarguraImagem): string {
  const { tenantId, produtoId, imagemId, versao } = validar(ref);
  if (!LARGURAS_IMAGEM.includes(largura)) throw new CaminhoInvalidoError('largura');
  return `publico/lojas/${tenantId}/produtos/${produtoId}/${imagemId}-v${versao}-${largura}.webp`;
}

/** URLs públicas das versões prontas, da menor para a maior. Sem base configurada, nenhuma. */
export function versoesPublicas(
  base: string | undefined,
  ref: RefImagem,
  larguras: readonly number[],
): { largura: number; url: string }[] {
  if (!base) return [];
  const raiz = base.replace(/\/+$/, '');
  return [...larguras]
    .filter((l): l is LarguraImagem => (LARGURAS_IMAGEM as readonly number[]).includes(l))
    .sort((a, b) => a - b)
    .map((largura) => ({ largura, url: `${raiz}/${caminhoDerivada(ref, largura)}` }));
}

/** Imagem da loja que não é de produto (logo e banners do tema). */
export interface RefImagemLoja {
  tenantId: string;
  imagemId: string;
  versao: number;
}

function validarLoja(ref: RefImagemLoja): RefImagemLoja {
  for (const campo of ['tenantId', 'imagemId'] as const) {
    if (!UUID.test(ref[campo])) throw new CaminhoInvalidoError(campo);
  }
  if (!Number.isInteger(ref.versao) || ref.versao < 1) throw new CaminhoInvalidoError('versao');
  return ref;
}

/** Original da imagem da loja (privado). A versão entra no nome: reenviar não sobrescreve. */
export function caminhoOriginalLoja(ref: RefImagemLoja): string {
  const { tenantId, imagemId, versao } = validarLoja(ref);
  return `originais/lojas/${tenantId}/aparencia/${imagemId}-v${versao}`;
}

/** Derivada em WebP da imagem da loja (pública, cache longo). */
export function caminhoDerivadaLoja(ref: RefImagemLoja, largura: LarguraImagem): string {
  const { tenantId, imagemId, versao } = validarLoja(ref);
  if (!LARGURAS_IMAGEM.includes(largura)) throw new CaminhoInvalidoError('largura');
  return `publico/lojas/${tenantId}/aparencia/${imagemId}-v${versao}-${largura}.webp`;
}

/** URLs públicas das versões prontas da imagem da loja, da menor para a maior. */
export function versoesPublicasLoja(
  base: string | undefined,
  ref: RefImagemLoja,
  larguras: readonly number[],
): { largura: number; url: string }[] {
  if (!base) return [];
  const raiz = base.replace(/\/+$/, '');
  return [...larguras]
    .filter((l): l is LarguraImagem => (LARGURAS_IMAGEM as readonly number[]).includes(l))
    .sort((a, b) => a - b)
    .map((largura) => ({ largura, url: `${raiz}/${caminhoDerivadaLoja(ref, largura)}` }));
}
