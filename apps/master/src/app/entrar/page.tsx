import type { Metadata } from 'next';
import { Entrar } from './entrar';

export const metadata: Metadata = { title: 'Entrar | Master' };

export default function PaginaEntrar() {
  return (
    <main className="conteudo-estreito">
      <h1>Entrar no Master</h1>
      <Entrar />
    </main>
  );
}
