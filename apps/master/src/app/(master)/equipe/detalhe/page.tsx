import { Carregando } from '@ecommerce/ui/painel';
import type { Metadata } from 'next';
import { Suspense } from 'react';
import { DetalhePessoa } from './detalhe-pessoa';

export const metadata: Metadata = { title: 'Pessoa da equipe | Master' };

export default function PaginaDetalhePessoa() {
  return (
    <Suspense fallback={<Carregando />}>
      <DetalhePessoa />
    </Suspense>
  );
}
