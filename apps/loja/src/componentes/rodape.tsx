import type { CategoriaVitrine, LojaVitrine } from '@ecommerce/contratos';
import { classes } from '@ecommerce/ui';
import Link from 'next/link';
import { ContatoLoja } from './contato-loja';

interface RodapeProps {
  loja: LojaVitrine;
  categorias: CategoriaVitrine[];
}

/** Rodapé num dos 3 modelos do tema (simples, colunas, minimo). */
export function Rodape({ loja, categorias }: RodapeProps) {
  const modelo = loja.tema.rodape;
  const ano = new Date().getFullYear();
  const direitos = (
    <p>
      © {ano} {loja.nome}
    </p>
  );
  if (modelo !== 'colunas') {
    return (
      <footer className={classes('rodape', `rodape--${modelo}`)}>
        <ContatoLoja email={loja.emailContato} />
        {direitos}
      </footer>
    );
  }
  const principais = categorias.filter((categoria) => categoria.categoriaPaiId === null);
  return (
    <footer className="rodape rodape--colunas">
      <div className="conteudo rodape__grade">
        <div>
          <p>
            <strong>{loja.nome}</strong>
          </p>
          <ContatoLoja email={loja.emailContato} />
          {direitos}
        </div>
        {principais.length > 0 ? (
          <nav aria-label="Categorias no rodapé">
            <ul>
              {principais.map((categoria) => (
                <li key={categoria.id}>
                  <Link href={`/c/${categoria.slug}`}>{categoria.nome}</Link>
                </li>
              ))}
            </ul>
          </nav>
        ) : null}
        <ul>
          <li>
            <Link href="/carrinho">Carrinho</Link>
          </li>
        </ul>
      </div>
    </footer>
  );
}
