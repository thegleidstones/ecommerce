import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Carregando } from '../../../../componentes/aviso';
import { EditarProduto } from './editar-produto';

export const metadata: Metadata = { title: 'Editar produto | Painel do lojista' };

export default function PaginaEditarProduto() {
  return (
    <Suspense fallback={<Carregando />}>
      <EditarProduto />
    </Suspense>
  );
}
