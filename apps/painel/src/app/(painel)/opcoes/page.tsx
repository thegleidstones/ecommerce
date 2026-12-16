import type { Metadata } from 'next';
import { Opcoes } from './opcoes';

export const metadata: Metadata = { title: 'Opções | Painel do lojista' };

export default function PaginaOpcoes() {
  return <Opcoes />;
}
