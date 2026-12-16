import { slugSchema } from '@ecommerce/contratos';
import { Botao, Imagem, Preco, SeletorGrade, SeloEsgotado } from '@ecommerce/ui';
import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import { exigirLoja, obterProduto } from '../../../lib/api-vitrine';
import { opcoesDaGrade, variacaoEmDestaque } from '../../../lib/grade';

interface Props {
  params: Promise<{ slug: string }>;
}

async function produtoDaRota(slug: string) {
  if (!slugSchema.safeParse(slug).success) notFound();
  const contexto = await exigirLoja();
  const resposta = await obterProduto(contexto, slug);
  if (!resposta) notFound();
  // Slug antigo: 301 para o atual (a API devolve o slug, e a loja responde o redirecionamento).
  if (resposta.tipo === 'redirecionamento') permanentRedirect(`/p/${resposta.slug}`);
  return resposta.produto;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const produto = await produtoDaRota((await params).slug);
  return { title: produto.nome };
}

export default async function PaginaProduto({ params }: Props) {
  const produto = await produtoDaRota((await params).slug);
  const destaque = variacaoEmDestaque(produto.variacoes);
  const opcoes = opcoesDaGrade(produto.variacoes);
  const emEstoque = produto.variacoes.some((v) => v.emEstoque);

  return (
    <article className="produto">
      <div className="galeria">
        {produto.imagens.length > 0 ? (
          produto.imagens.map((imagem, indice) => (
            <Imagem
              key={imagem.id}
              versoes={imagem.versoes}
              alt={imagem.textoAlternativo ?? produto.nome}
              tamanhos="(min-width: 48rem) 60vw, 85vw"
              prioritaria={indice === 0}
            />
          ))
        ) : (
          <Imagem versoes={[]} alt="" />
        )}
      </div>
      <div className="produto__info">
        <div>
          <h1>{produto.nome}</h1>
          {produto.marca ? <p className="produto__marca">{produto.marca}</p> : null}
        </div>
        {destaque ? (
          <Preco
            precoCentavos={destaque.precoCentavos}
            precoPromocionalCentavos={destaque.precoPromocionalCentavos}
            tamanho="grande"
          />
        ) : null}
        {emEstoque ? null : <SeloEsgotado />}
        {opcoes.map((opcao) => (
          <SeletorGrade
            key={opcao.opcaoId}
            legenda={opcao.nome}
            nome={`opcao-${opcao.opcaoId}`}
            valores={opcao.valores}
          />
        ))}
        {/* O carrinho chega na fatia 5. */}
        <Botao largo disabled>
          {emEstoque ? 'Adicionar ao carrinho' : 'Esgotado'}
        </Botao>
        {produto.descricao ? <p className="produto__descricao">{produto.descricao}</p> : null}
      </div>
    </article>
  );
}
