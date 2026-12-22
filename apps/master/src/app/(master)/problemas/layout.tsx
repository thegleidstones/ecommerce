'use client';

import { Aviso } from '@ecommerce/ui/painel';
import type { ReactNode } from 'react';
import { useSessao } from '../../../lib/sessao';

/** Sem a permissão, a tela nem chama a API. */
export default function LayoutProblemas({ children }: { children: ReactNode }) {
  const { pode } = useSessao();
  if (pode('eventos.reenviar')) return children;
  return (
    <>
      <h1>Problemas</h1>
      <Aviso tipo="alerta">Seu papel não permite ver os problemas.</Aviso>
    </>
  );
}
