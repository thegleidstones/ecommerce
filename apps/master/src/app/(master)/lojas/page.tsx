import type { Metadata } from 'next';
import { ListaLojas } from './lista-lojas';

export const metadata: Metadata = { title: 'Lojas | Master' };

export default function PaginaLojas() {
  return <ListaLojas />;
}
