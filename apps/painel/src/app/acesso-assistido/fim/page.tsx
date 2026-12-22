import type { Metadata } from 'next';
import { FimAcesso } from './fim-acesso';

export const metadata: Metadata = { title: 'Acesso de suporte encerrado | Painel do lojista' };

export default function PaginaFimAcesso() {
  return (
    <main className="conteudo-estreito">
      <FimAcesso />
    </main>
  );
}
