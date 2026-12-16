import type { Metadata } from 'next';
import { NovoProduto } from './novo-produto';

export const metadata: Metadata = { title: 'Novo produto | Painel do lojista' };

export default function PaginaNovoProduto() {
  return <NovoProduto />;
}
