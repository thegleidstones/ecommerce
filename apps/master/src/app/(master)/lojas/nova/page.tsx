import type { Metadata } from 'next';
import { NovaLoja } from './nova-loja';

export const metadata: Metadata = { title: 'Cadastrar loja | Master' };

export default function PaginaNovaLoja() {
  return <NovaLoja />;
}
