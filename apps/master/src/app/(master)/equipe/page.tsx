import type { Metadata } from 'next';
import { ListaEquipe } from './lista-equipe';

export const metadata: Metadata = { title: 'Equipe | Master' };

export default function PaginaEquipe() {
  return <ListaEquipe />;
}
