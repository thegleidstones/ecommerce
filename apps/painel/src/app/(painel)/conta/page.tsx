import type { Metadata } from 'next';
import { Conta } from './conta';

export const metadata: Metadata = { title: 'Minha conta | Painel do lojista' };

export default function PaginaConta() {
  return <Conta />;
}
