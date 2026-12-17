import type { Metadata } from 'next';
import { Aparencia } from './aparencia';

export const metadata: Metadata = { title: 'Aparência | Painel do lojista' };

export default function PaginaAparencia() {
  return <Aparencia />;
}
