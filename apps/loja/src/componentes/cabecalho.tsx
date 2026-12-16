import type { CategoriaVitrine, LojaVitrine } from '@ecommerce/contratos';
import { Imagem, classes } from '@ecommerce/ui';
import Link from 'next/link';

interface CabecalhoProps {
  loja: LojaVitrine;
  /** Só as categorias de primeiro nível aparecem no menu. */
  categorias: CategoriaVitrine[];
}

/** Cabeçalho num dos 3 modelos do tema (classico, centralizado, minimo). */
export function Cabecalho({ loja, categorias }: CabecalhoProps) {
  const modelo = loja.tema.cabecalho;
  const principais = categorias.filter((categoria) => categoria.categoriaPaiId === null);
  return (
    <header className={classes('cabecalho', `cabecalho--${modelo}`)}>
      <div className="conteudo cabecalho__barra">
        <Link href="/" className="cabecalho__marca">
          {loja.tema.logo ? (
            <span className="cabecalho__logo">
              <Imagem
                versoes={loja.tema.logo.versoes}
                alt={loja.nome}
                tamanhos="10rem"
                prioritaria
              />
            </span>
          ) : (
            loja.nome
          )}
        </Link>
        <Link href="/carrinho" className="cabecalho__carrinho">
          Carrinho
        </Link>
      </div>
      {modelo !== 'minimo' && principais.length > 0 ? (
        <nav aria-label="Categorias" className="conteudo cabecalho__nav">
          {principais.map((categoria) => (
            <Link key={categoria.id} href={`/c/${categoria.slug}`}>
              {categoria.nome}
            </Link>
          ))}
        </nav>
      ) : null}
    </header>
  );
}
