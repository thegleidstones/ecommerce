'use client';

import { Aviso } from '@ecommerce/ui/painel';
import type { ReactNode } from 'react';
import { useSessao } from '../../../lib/sessao';

/** Todas as telas da equipe pedem a mesma permissão: sem ela, nem chamam a API. */
export default function LayoutEquipe({ children }: { children: ReactNode }) {
  const { pode } = useSessao();
  if (pode('equipe.gerir')) return children;
  return (
    <>
      <h1>Equipe</h1>
      <Aviso tipo="alerta">Seu papel não permite ver a equipe.</Aviso>
    </>
  );
}
