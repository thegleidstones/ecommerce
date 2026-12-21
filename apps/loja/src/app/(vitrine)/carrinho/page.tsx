import { MAX_UNIDADES_LINHA, type ItemCarrinho } from '@ecommerce/contratos';
import { Botao, formatarCentavos, Imagem, Preco } from '@ecommerce/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { exigirLoja, lerCarrinho } from '../../../lib/api-vitrine';
import { tokenDoCarrinho } from '../../../lib/carrinho';
import { alterarNoCarrinhoAcao, removerDoCarrinhoAcao } from './acoes';
import { mensagemDoErro } from './erros';

export const metadata: Metadata = { title: 'Carrinho', robots: { index: false } };

interface Props {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const QUANTIDADES = Array.from({ length: MAX_UNIDADES_LINHA }, (_, i) => i + 1);

function descricaoDaGrade(item: ItemCarrinho): string {
  return item.valores.map((v) => `${v.opcao}: ${v.valor}`).join(' · ');
}

function LinhaCarrinho({ item }: { item: ItemCarrinho }) {
  const grade = descricaoDaGrade(item);
  return (
    <li className="carrinho__item">
      <Link href={`/p/${item.produto.slug}`} className="carrinho__imagem" tabIndex={-1}>
        <Imagem versoes={item.imagem?.versoes ?? []} alt="" tamanhos="6rem" />
      </Link>
      <div className="carrinho__dados">
        <Link href={`/p/${item.produto.slug}`} className="carrinho__nome">
          {item.produto.nome}
        </Link>
        {grade ? <p className="aviso">{grade}</p> : null}
        <Preco
          precoCentavos={item.precoCentavos}
          precoPromocionalCentavos={item.precoPromocionalCentavos}
        />
        {item.avisos.includes('indisponivel') ? (
          <p className="carrinho__alerta">
            Indisponível nesta quantidade. Diminua a quantidade ou remova o item.
          </p>
        ) : null}
        {item.avisos.includes('preco_alterado') ? (
          <p className="carrinho__alerta">O preço mudou desde que você adicionou.</p>
        ) : null}
        <div className="carrinho__acoes">
          <form action={alterarNoCarrinhoAcao} className="carrinho__quantidade">
            <input type="hidden" name="variacao" value={item.variacaoId} />
            <label>
              <span className="ui-oculto">Quantidade de {item.produto.nome}</span>
              <select name="quantidade" defaultValue={item.quantidade}>
                {QUANTIDADES.map((q) => (
                  <option key={q} value={q}>
                    {q}
                  </option>
                ))}
              </select>
            </label>
            <Botao type="submit" variante="secundario">
              Atualizar
            </Botao>
          </form>
          <form action={removerDoCarrinhoAcao}>
            <input type="hidden" name="variacao" value={item.variacaoId} />
            <Botao type="submit" variante="secundario">
              Remover<span className="ui-oculto"> {item.produto.nome}</span>
            </Botao>
          </form>
        </div>
      </div>
    </li>
  );
}

/** Página do carrinho (privada, sem cache: `private, no-store` no proxy.ts). */
export default async function Carrinho({ searchParams }: Props) {
  const contexto = await exigirLoja();
  const carrinho = await lerCarrinho(contexto, await tokenDoCarrinho());
  const erro = mensagemDoErro((await searchParams).erro);

  return (
    <section className="carrinho">
      <h1>Seu carrinho</h1>
      {erro ? (
        <p className="carrinho__alerta" role="alert">
          {erro}
        </p>
      ) : null}
      {carrinho.itens.length === 0 ? (
        <div className="vazio">
          <p>Seu carrinho está vazio.</p>
          <p>
            <Link href="/">Continuar comprando</Link>
          </p>
        </div>
      ) : (
        <>
          <ul className="carrinho__itens">
            {carrinho.itens.map((item) => (
              <LinhaCarrinho key={item.variacaoId} item={item} />
            ))}
          </ul>
          <div className="carrinho__resumo">
            <p>
              Subtotal ({carrinho.totalUnidades} {carrinho.totalUnidades === 1 ? 'item' : 'itens'}):{' '}
              <strong>{formatarCentavos(carrinho.subtotalCentavos)}</strong>
            </p>
            <p className="aviso">Frete calculado no checkout.</p>
            {/* <a>, não <Link>: na navegação interna valeria a CSP do carrinho, que bloqueia o
                iframe do desafio anti-robô (frame-src só existe em /checkout). */}
            <a href="/checkout" className="ui-botao ui-botao--primario ui-botao--largo">
              Finalizar compra
            </a>
            <Link href="/">Continuar comprando</Link>
          </div>
        </>
      )}
    </section>
  );
}
