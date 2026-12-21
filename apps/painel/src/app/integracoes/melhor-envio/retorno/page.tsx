import type { Metadata } from 'next';
import { Retorno } from './retorno';

// Fora do grupo (painel): a página limpa code e state da URL antes de carregar a sessão. Sem
// referrer, nenhum pedido desta página leva a URL de retorno.
export const metadata: Metadata = {
  title: 'Conectando o Melhor Envio | Painel do lojista',
  referrer: 'no-referrer',
};

export default function PaginaRetornoMelhorEnvio() {
  return <Retorno />;
}
