import type { Metadata } from 'next';
import { DadosLoja } from './dados-loja';

export const metadata: Metadata = { title: 'Dados da loja | Painel do lojista' };

export default function PaginaDadosLoja() {
  return <DadosLoja />;
}
