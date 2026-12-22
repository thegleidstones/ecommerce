import type { Metadata } from 'next';
import { ListaProblemas } from './lista-problemas';

export const metadata: Metadata = { title: 'Problemas | Master' };

export default function PaginaProblemas() {
  return <ListaProblemas />;
}
