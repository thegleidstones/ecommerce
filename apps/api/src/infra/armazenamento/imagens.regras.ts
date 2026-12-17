/*
 * Conferência do arquivo antes de entregar ao sharp (que também lê SVG, GIF, TIFF, HEIF...):
 * o tipo declarado pelo navegador não vale nada sozinho.
 */

export type TipoAceito = 'image/jpeg' | 'image/png' | 'image/webp';

/** Tipo real pelos bytes iniciais, ou null se não for JPEG, PNG ou WebP. */
export function tipoPelosBytes(bytes: Uint8Array): TipoAceito | null {
  const b = (i: number) => bytes[i];
  if (bytes.length >= 3 && b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return 'image/jpeg';
  if (
    bytes.length >= 8 &&
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((valor, i) => b(i) === valor)
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12 &&
    String.fromCharCode(b(0)!, b(1)!, b(2)!, b(3)!) === 'RIFF' &&
    String.fromCharCode(b(8)!, b(9)!, b(10)!, b(11)!) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

/** Formato do sharp correspondente ao tipo. */
export const FORMATO_DO_TIPO: Record<TipoAceito, string> = {
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/** Limites do original: ~40 megapixels e no máximo 10.000 px de lado. */
export const LIMITE_PIXELS = 40_000_000;
export const LIMITE_LADO = 10_000;
/** Quantas versões antigas, no máximo, são limpas de uma vez. */
export const VERSOES_LIMPAS = 10;
