'use client';

import { ErroPagina } from '../componentes/erro-pagina';

/** Falha fora dos grupos (ou no layout de um deles): a raiz não tem `<main>`. */
export default function Erro({ reset }: { error: Error; reset: () => void }) {
  return (
    <main id="conteudo" className="conteudo">
      <ErroPagina reset={reset} />
    </main>
  );
}
