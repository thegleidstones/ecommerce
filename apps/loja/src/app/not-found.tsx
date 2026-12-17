import { NaoEncontrada } from '../componentes/nao-encontrada';

/** Endereço que não existe em nenhum grupo: a raiz não tem `<main>`, então ele vem aqui. */
export default function NaoEncontradaRaiz() {
  return (
    <main id="conteudo" className="conteudo">
      <NaoEncontrada />
    </main>
  );
}
