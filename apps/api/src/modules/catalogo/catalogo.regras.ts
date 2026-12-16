import { gerarSlug } from '@ecommerce/contratos';

/*
 * Regras puras do catálogo (sem banco), testadas em tests/catalogo.regras.spec.ts.
 */

/** Primeiro slug livre a partir de `base`: base, base-2, base-3... */
export function slugLivre(base: string, ocupados: ReadonlySet<string>): string {
  const raiz = base || 'produto';
  if (!ocupados.has(raiz)) return raiz;
  for (let n = 2; ; n++) {
    const candidato = `${raiz.slice(0, 110)}-${n}`;
    if (!ocupados.has(candidato)) return candidato;
  }
}

/** Assinatura da combinação: ids dos valores ordenados ('' é a variação "Única"). */
export function assinatura(valorIds: readonly string[]): string {
  return [...valorIds].sort().join(',');
}

/** Pedaço do SKU a partir de um texto: maiúsculas, sem acento, só letras e números. */
function parteSku(texto: string, tamanho: number): string {
  return gerarSlug(texto).replace(/-/g, '').toUpperCase().slice(0, tamanho);
}

/** SKU sugerido: base do slug + valores (ex.: CALCAJEANS-P-AZUL), único na loja. */
export function skuLivre(
  slug: string,
  valores: readonly string[],
  ocupados: ReadonlySet<string>,
): string {
  const base = [parteSku(slug, 24) || 'PRODUTO', ...valores.map((v) => parteSku(v, 10))]
    .filter(Boolean)
    .join('-')
    .slice(0, 54);
  if (!ocupados.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidato = `${base}-${n}`;
    if (!ocupados.has(candidato)) return candidato;
  }
}

/** Produto cartesiano das listas (ordem preservada). [[a,b],[x]] → [[a,x],[b,x]]. */
export function combinacoes<T>(listas: readonly (readonly T[])[]): T[][] {
  return listas.reduce<T[][]>(
    (acumulado, lista) => acumulado.flatMap((parcial) => lista.map((item) => [...parcial, item])),
    [[]],
  );
}

/** Escapa %, _ e \ para usar o termo dentro de LIKE. */
export function escaparLike(termo: string): string {
  return termo.replace(/[\\%_]/g, (caractere) => `\\${caractere}`);
}
