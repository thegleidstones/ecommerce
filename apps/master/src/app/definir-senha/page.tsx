import type { Metadata } from 'next';
import Link from 'next/link';
import { DefinirSenha } from './definir-senha';

export const metadata: Metadata = { title: 'Definir senha | Master' };

/** Senha pelo link que o administrador (ou o comando equipe:admin) gerou. */
export default function PaginaDefinirSenha() {
  return (
    <main className="conteudo-estreito">
      <h1>Definir a sua senha</h1>
      <DefinirSenha>
        <p>
          Já definiu a sua senha? <Link href="/entrar">Entrar no Master</Link>
        </p>
      </DefinirSenha>
    </main>
  );
}
