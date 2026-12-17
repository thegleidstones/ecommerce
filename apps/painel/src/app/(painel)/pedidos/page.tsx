import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Carregando } from '../../../componentes/aviso';
import { ListaPedidos } from './lista-pedidos';

export const metadata: Metadata = { title: 'Pedidos | Painel do lojista' };

export default function PaginaPedidos() {
  return (
    <Suspense fallback={<Carregando />}>
      <ListaPedidos />
    </Suspense>
  );
}
