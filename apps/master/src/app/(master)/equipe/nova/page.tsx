import type { Metadata } from 'next';
import { NovaPessoa } from './nova-pessoa';

export const metadata: Metadata = { title: 'Adicionar pessoa | Master' };

export default function PaginaNovaPessoa() {
  return <NovaPessoa />;
}
