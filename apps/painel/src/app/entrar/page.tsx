import type { Metadata } from 'next';
import { EstadoApi } from '../estado-api';
import { Entrar } from './entrar';

export const metadata: Metadata = { title: 'Entrar | Painel do lojista' };

export default function PaginaEntrar() {
  return (
    <main className="conteudo-estreito">
      <h1>Entrar no painel</h1>
      <Entrar />
      <details>
        <summary>Estado da API</summary>
        <EstadoApi />
      </details>
    </main>
  );
}
