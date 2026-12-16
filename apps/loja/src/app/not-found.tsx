import Link from 'next/link';
import { obterLoja } from '../lib/api-vitrine';

/**
 * 404 único: página, produto ou categoria inexistente, e também loja inexistente, pendente ou
 * suspensa. Não diz o motivo.
 */
export default async function NaoEncontrada() {
  const contexto = await obterLoja();
  return (
    <section className="vazio">
      <h1>Página não encontrada</h1>
      {contexto ? (
        <p>
          <Link href="/">Voltar ao início</Link>
        </p>
      ) : (
        <p>Confira o endereço digitado.</p>
      )}
    </section>
  );
}
