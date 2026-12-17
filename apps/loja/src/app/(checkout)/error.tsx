'use client';

import { ErroPagina } from '../../componentes/erro-pagina';

/** Falha numa página do grupo: o aviso aparece dentro do layout dele. */
export default function ErroNoGrupo({ reset }: { error: Error; reset: () => void }) {
  return <ErroPagina reset={reset} />;
}
