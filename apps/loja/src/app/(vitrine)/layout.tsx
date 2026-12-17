import type { ReactNode } from 'react';
import { Cabecalho } from '../../componentes/cabecalho';
import { Rodape } from '../../componentes/rodape';
import { listarCategorias, obterLoja } from '../../lib/api-vitrine';

/** Páginas da vitrine: cabeçalho e rodapé nos modelos do tema, com as categorias. */
export default async function LayoutVitrine({ children }: { children: ReactNode }) {
  const contexto = await obterLoja();
  const categorias = contexto ? await listarCategorias(contexto) : [];
  return (
    <>
      {contexto ? <Cabecalho loja={contexto.loja} categorias={categorias} /> : null}
      <main id="conteudo" className="conteudo">
        {children}
      </main>
      {contexto ? <Rodape loja={contexto.loja} categorias={categorias} /> : null}
    </>
  );
}
