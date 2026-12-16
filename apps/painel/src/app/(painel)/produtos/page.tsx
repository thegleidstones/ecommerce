import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Carregando } from '../../../componentes/aviso';
import { ListaProdutos } from './lista-produtos';

export const metadata: Metadata = { title: 'Produtos | Painel do lojista' };

export default function PaginaProdutos() {
  return (
    <Suspense fallback={<Carregando />}>
      <ListaProdutos />
    </Suspense>
  );
}
