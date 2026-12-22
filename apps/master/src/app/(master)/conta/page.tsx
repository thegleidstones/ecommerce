import type { Metadata } from 'next';
import { Conta } from './conta';

export const metadata: Metadata = { title: 'Minha conta | Master' };

export default function PaginaConta() {
  return <Conta />;
}
