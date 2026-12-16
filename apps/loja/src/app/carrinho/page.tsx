import type { Metadata } from 'next';
import Link from 'next/link';
import { exigirLoja } from '../../lib/api-vitrine';

export const metadata: Metadata = { title: 'Carrinho', robots: { index: false } };

/** Página do carrinho (privada, sem cache). O conteúdo chega na fatia 5. */
export default async function Carrinho() {
  await exigirLoja();
  return (
    <section className="vazio">
      <h1>Seu carrinho</h1>
      <p>Seu carrinho está vazio.</p>
      <p>
        <Link href="/">Continuar comprando</Link>
      </p>
    </section>
  );
}
