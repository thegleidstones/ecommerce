import type { Metadata } from 'next';
import Link from 'next/link';
import { EsqueciSenha } from './esqueci-senha';

export const metadata: Metadata = { title: 'Esqueci a senha | Painel do lojista' };

export default function PaginaEsqueciSenha() {
  return (
    <main className="conteudo-estreito">
      <h1>Esqueci a senha</h1>
      <EsqueciSenha />
      <p>
        <Link href="/entrar">Voltar para a entrada</Link>
      </p>
    </main>
  );
}
