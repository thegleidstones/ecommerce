import 'server-only';
import { createHash, createHmac } from 'node:crypto';
import {
  CABECALHOS_VITRINE,
  RESUMO_CORPO_VAZIO,
  textoAssinaturaVitrine,
  type PartesAssinaturaVitrine,
} from '@ecommerce/contratos';

/** SHA-256 (hex) do corpo exato que vai na chamada; sem corpo, o resumo do vazio. */
export function resumoCorpo(corpo: string | undefined): string {
  if (corpo === undefined || corpo.length === 0) return RESUMO_CORPO_VAZIO;
  return createHash('sha256').update(corpo, 'utf8').digest('hex');
}

/**
 * Cabeçalhos assinados de uma chamada /vitrine (decisão 0005). Mesmo texto e mesmo HMAC-SHA256
 * que a API confere em assinatura-vitrine.ts. O caminho tem de ser exatamente o enviado, com a
 * query já codificada; o corpo, os bytes exatos enviados; o carrinho, o token do cabeçalho; a
 * idempotência, a Idempotency-Key do checkout (v3).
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
    ...(partes.carrinho ? { [CABECALHOS_VITRINE.carrinho]: partes.carrinho } : {}),
    ...(partes.idempotencia ? { [CABECALHOS_VITRINE.idempotencia]: partes.idempotencia } : {}),
  };
}
