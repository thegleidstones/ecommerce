import type { CategoriaResposta } from '@ecommerce/contratos';
import { describe, expect, it } from 'vitest';
import { categoriasEmArvore, comDescendentes } from './categorias';

function categoria(id: string, nome: string, pai: string | null, ordem = 0): CategoriaResposta {
  return { id, nome, slug: id, categoriaPaiId: pai, ordem };
}

const LISTA = [
  categoria('c', 'Camisetas', 'a'),
  categoria('a', 'Roupas', null, 1),
  categoria('b', 'Acessórios', null, 0),
  categoria('d', 'Manga longa', 'c'),
];

describe('categoriasEmArvore', () => {
  it('ordena pai antes dos filhos, com o nível', () => {
    expect(categoriasEmArvore(LISTA).map((c) => [c.categoria.nome, c.nivel])).toEqual([
      ['Acessórios', 0],
      ['Roupas', 0],
      ['Camisetas', 1],
      ['Manga longa', 2],
    ]);
  });

  it('pai desconhecido vira raiz', () => {
    expect(categoriasEmArvore([categoria('x', 'Solta', 'nao-existe')])[0]?.nivel).toBe(0);
  });
});

describe('comDescendentes', () => {
  it('inclui filhos e netos', () => {
    expect([...comDescendentes(LISTA, 'a')].sort()).toEqual(['a', 'c', 'd']);
  });
});
