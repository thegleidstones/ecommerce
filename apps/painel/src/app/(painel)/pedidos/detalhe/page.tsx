import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Carregando } from '../../../../componentes/aviso';
import { DetalhePedido } from './detalhe-pedido';

export const metadata: Metadata = { title: 'Pedido | Painel do lojista' };

export default function PaginaDetalhePedido() {
  return (
    <Suspense fallback={<Carregando />}>
      <DetalhePedido />
    </Suspense>
  );
}
