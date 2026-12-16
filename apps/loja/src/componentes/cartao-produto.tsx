import type { ProdutoVitrineResumo } from '@ecommerce/contratos';
import { Imagem, Preco, SeloEsgotado } from '@ecommerce/ui';
import Link from 'next/link';

interface CartaoProdutoProps {
  produto: ProdutoVitrineResumo;
  /** Os primeiros cartões da página aparecem sem rolar: carregam já. */
  prioritario?: boolean;
}

export function CartaoProduto({ produto, prioritario = false }: CartaoProdutoProps) {
  return (
    <Link href={`/p/${produto.slug}`} className="cartao-produto">
      <span className="cartao-produto__imagem">
        <Imagem
          versoes={produto.imagem?.versoes ?? []}
          alt={produto.imagem?.textoAlternativo ?? produto.nome}
          tamanhos="(min-width: 64rem) 25vw, (min-width: 48rem) 33vw, 50vw"
          prioritaria={prioritario}
        />
        {produto.emEstoque ? null : <SeloEsgotado />}
      </span>
      <span>
        <h2 className="cartao-produto__nome">{produto.nome}</h2>
        {produto.marca ? <p className="cartao-produto__marca">{produto.marca}</p> : null}
      </span>
      {produto.precoAPartirDeCentavos !== null ? (
        <Preco
          precoCentavos={produto.precoCheioCentavos ?? produto.precoAPartirDeCentavos}
          precoPromocionalCentavos={
            produto.precoCheioCentavos !== null ? produto.precoAPartirDeCentavos : null
          }
        />
      ) : null}
    </Link>
  );
}

export function GradeProdutos({ produtos }: { produtos: ProdutoVitrineResumo[] }) {
  if (produtos.length === 0) {
    return <p className="vazio">Nenhum produto por aqui ainda.</p>;
  }
  return (
    <ul className="grade-produtos">
      {produtos.map((produto, indice) => (
        <li key={produto.id}>
          <CartaoProduto produto={produto} prioritario={indice < 2} />
        </li>
      ))}
    </ul>
  );
}
