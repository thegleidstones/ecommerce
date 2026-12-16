import { createHmac } from 'node:crypto';
import {
  CABECALHOS_VITRINE,
  textoAssinaturaVitrine,
  type PartesAssinaturaVitrine,
} from '@ecommerce/contratos';

/**
 * Cabeçalhos assinados de uma chamada /vitrine (decisão 0005). Mesmo texto e mesmo HMAC-SHA256
 * que a API confere em assinatura-vitrine.ts. O caminho tem de ser exatamente o enviado, com a
 * query já codificada.
 */
export function cabecalhosAssinados(
  chave: Buffer,
  partes: PartesAssinaturaVitrine,
): Record<string, string> {
  const assinatura = createHmac('sha256', chave)
    .update(textoAssinaturaVitrine(partes))
    .digest('hex');
  return {
    [CABECALHOS_VITRINE.host]: partes.host,
    [CABECALHOS_VITRINE.ip]: partes.ip,
    [CABECALHOS_VITRINE.momento]: partes.momento,
    [CABECALHOS_VITRINE.assinatura]: assinatura,
  };
}
