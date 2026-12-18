import type { Metadata } from 'next';
import { Integracoes } from './integracoes';

export const metadata: Metadata = { title: 'Integrações | Painel do lojista' };

export default function PaginaIntegracoes() {
  return <Integracoes />;
}
