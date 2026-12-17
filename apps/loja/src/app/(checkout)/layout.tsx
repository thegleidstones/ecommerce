import { Imagem } from '@ecommerce/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { obterLoja } from '../../lib/api-vitrine';

/**
 * Checkout e pedido: layout mínimo, só a marca da loja (logo ou nome). Sem menu, banner ou seção
 * do tema, para nada além do necessário rodar onde o comprador digita os dados.
 */
export default async function LayoutCheckout({ children }: { children: ReactNode }) {
  const contexto = await obterLoja();
  return (
    <>
      {contexto ? (
        <header className="checkout-topo">
          <div className="conteudo checkout-topo__barra">
            <Link href="/" className="cabecalho__marca">
              {contexto.loja.tema.logo ? (
                <span className="cabecalho__logo">
                  <Imagem
                    versoes={contexto.loja.tema.logo.versoes}
                    alt={contexto.loja.nome}
                    tamanhos="10rem"
                    prioritaria
                  />
                </span>
              ) : (
                contexto.loja.nome
              )}
            </Link>
            <span className="aviso">Compra segura</span>
          </div>
        </header>
      ) : null}
      <main id="conteudo" className="conteudo checkout">
        {children}
      </main>
    </>
  );
}
