import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Carregando } from '../../../componentes/aviso';
import { Estoque } from './estoque';

export const metadata: Metadata = { title: 'Estoque | Painel do lojista' };

export default function PaginaEstoque() {
  return (
    <Suspense fallback={<Carregando />}>
      <Estoque />
    </Suspense>
  );
}
