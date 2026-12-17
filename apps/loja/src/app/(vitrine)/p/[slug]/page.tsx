import { slugSchema } from '@ecommerce/contratos';
import { Botao, Imagem, Preco, SeletorGrade, SeloEsgotado } from '@ecommerce/ui';
import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import { exigirLoja, obterProduto } from '../../../../lib/api-vitrine';
import { adicionarAoCarrinhoAcao } from '../../carrinho/acoes';
import { mensagemDoErro } from '../../carrinho/erros';
import { opcoesDaGrade, variacaoEmDestaque } from '../../../../lib/grade';

interface Props {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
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

function valorUnico(valores: { id: string; esgotado: boolean }[]): string | null {
  const aVenda = valores.filter((v) => !v.esgotado);
  return valores.length === 1 && aVenda.length === 1 ? aVenda[0]!.id : null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const produto = await produtoDaRota((await params).slug);
  return { title: produto.nome };
}

export default async function PaginaProduto({ params, searchParams }: Props) {
  const produto = await produtoDaRota((await params).slug);
  const erro = mensagemDoErro((await searchParams).erro);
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
        {/* Formulário comum (funciona sem JavaScript): a variação sai da grade, no servidor. */}
        <form action={adicionarAoCarrinhoAcao} className="produto__compra">
          <input type="hidden" name="produto" value={produto.slug} />
          {opcoes.map((opcao) => (
            <SeletorGrade
              key={opcao.opcaoId}
              legenda={opcao.nome}
              nome={`opcao-${opcao.opcaoId}`}
              valores={opcao.valores}
              // Opção com um só valor à venda já vem escolhida.
              selecionado={valorUnico(opcao.valores)}
            />
          ))}
          {erro ? (
            <p className="produto__erro" role="alert">
              {erro}
            </p>
          ) : null}
          <Botao type="submit" largo disabled={!emEstoque}>
            {emEstoque ? 'Adicionar ao carrinho' : 'Esgotado'}
          </Botao>
        </form>
        {produto.descricao ? <p className="produto__descricao">{produto.descricao}</p> : null}
      </div>
    </article>
  );
}
