import { subdominioDoHost } from '@ecommerce/contratos';

/**
 * Host da requisição, se for de uma loja (`<subdominio>.<DOMINIO_LOJAS>`); senão, null.
 *
 * Depois do `redirect` de uma Server Action, o Next renderiza o destino com um fetch interno à
 * própria réplica (Host = endereço interno) e põe o Host original em X-Forwarded-Host. Só nesse
 * caso (Host que não é de loja) vale o X-Forwarded-Host, conferido pela mesma regra. Forjá-lo só
 * mostraria outra vitrine pública: a chave do cache e a do carrinho levam a loja do endereço.
 */
export function hostDaRequisicao(
  host: string | null,
  hostEncaminhado: string | null,
  dominioLojas: string,
): string | null {
  for (const candidato of [host, hostEncaminhado]) {
    if (!candidato) continue;
    const subdominio = subdominioDoHost(candidato, dominioLojas);
    if (subdominio) return `${subdominio}.${dominioLojas}`;
  }
  return null;
}
