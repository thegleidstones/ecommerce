import { Carregando } from '@ecommerce/ui/painel';
import type { Metadata } from 'next';
import { Suspense } from 'react';
import { DetalheLoja } from './detalhe-loja';

export const metadata: Metadata = { title: 'Loja | Master' };

export default function PaginaDetalheLoja() {
  return (
    <Suspense fallback={<Carregando />}>
      <DetalheLoja />
    </Suspense>
  );
}
