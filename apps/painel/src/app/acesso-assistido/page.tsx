import type { Metadata } from 'next';
import { EntradaAcesso } from './entrada-acesso';

// Fora do grupo (painel): o acesso é conferido antes de a aba guardar qualquer coisa.
export const metadata: Metadata = {
  title: 'Acesso de suporte | Painel do lojista',
  referrer: 'no-referrer',
};

export default function PaginaAcessoAssistido() {
  return (
    <main className="conteudo-estreito">
      <h1>Acesso de suporte</h1>
      <EntradaAcesso />
    </main>
  );
}
