import type { Metadata } from 'next';
import { Categorias } from './categorias';

export const metadata: Metadata = { title: 'Categorias | Painel do lojista' };

export default function PaginaCategorias() {
  return <Categorias />;
}
