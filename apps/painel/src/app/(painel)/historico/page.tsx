import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Carregando } from '../../../componentes/aviso';
import { Historico } from './historico';

export const metadata: Metadata = { title: 'Histórico | Painel do lojista' };

export default function PaginaHistorico() {
  return (
    <Suspense fallback={<Carregando />}>
      <Historico />
    </Suspense>
  );
}
