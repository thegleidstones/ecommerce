import type { Metadata } from 'next';
import { DefinirSenha } from './definir-senha';

export const metadata: Metadata = { title: 'Criar senha | Painel do lojista' };

export default function PaginaDefinirSenha() {
  return (
    <main className="conteudo-estreito">
      <h1>Criar a sua senha</h1>
      <DefinirSenha />
    </main>
  );
}
