import type { CategoriaResposta } from '@ecommerce/contratos';

export interface CategoriaNaArvore {
  categoria: CategoriaResposta;
  nivel: number;
}

/** Categorias em ordem de árvore (pai antes dos filhos), com a profundidade para recuo. */
export function categoriasEmArvore(categorias: readonly CategoriaResposta[]): CategoriaNaArvore[] {
  const ids = new Set(categorias.map((c) => c.id));
  const filhos = new Map<string | null, CategoriaResposta[]>();
  for (const categoria of categorias) {
    const pai =
      categoria.categoriaPaiId && ids.has(categoria.categoriaPaiId)
        ? categoria.categoriaPaiId
        : null;
    filhos.set(pai, [...(filhos.get(pai) ?? []), categoria]);
  }
  const resultado: CategoriaNaArvore[] = [];
  const vistos = new Set<string>();
  const visitar = (pai: string | null, nivel: number) => {
    const lista = [...(filhos.get(pai) ?? [])].sort(
      (a, b) => a.ordem - b.ordem || a.nome.localeCompare(b.nome, 'pt-BR'),
    );
    for (const categoria of lista) {
      if (vistos.has(categoria.id)) continue;
      vistos.add(categoria.id);
      resultado.push({ categoria, nivel });
      visitar(categoria.id, nivel + 1);
    }
  };
  visitar(null, 0);
  return resultado;
}

/** Ids da categoria e de todas as descendentes (não podem ser escolhidas como pai dela). */
export function comDescendentes(categorias: readonly CategoriaResposta[], id: string): Set<string> {
  const resultado = new Set([id]);
  let cresceu = true;
  while (cresceu) {
    cresceu = false;
    for (const c of categorias) {
      if (c.categoriaPaiId && resultado.has(c.categoriaPaiId) && !resultado.has(c.id)) {
        resultado.add(c.id);
        cresceu = true;
      }
    }
  }
  return resultado;
}
