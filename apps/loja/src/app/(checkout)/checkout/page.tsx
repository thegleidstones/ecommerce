import { randomUUID } from 'node:crypto';
import { UFS, type MetodoPagamento } from '@ecommerce/contratos';
import { Botao, Campo, formatarCentavos } from '@ecommerce/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { cotarFrete, exigirLoja, lerCarrinho } from '../../../lib/api-vitrine';
import { cepDoCheckout } from '../../../lib/cep-checkout';
import { tokenDoCarrinho } from '../../../lib/carrinho';
import { estadoInicial } from '../../../lib/checkout';
import { definirCepAcao } from './acoes';
import { FormularioCompra } from './formulario-compra';

export const metadata: Metadata = { title: 'Finalizar compra', robots: { index: false } };

interface Props {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const ROTULOS_PAGAMENTO: Record<MetodoPagamento, string> = {
  pix: 'Pix',
  cartao: 'Cartão de crédito',
};
/** Só Pix por enquanto (fatia 4a): o cartão espera o gateway real (a API responde 409). */
const METODOS_DISPONIVEIS: readonly MetodoPagamento[] = ['pix'];
const METODOS = METODOS_DISPONIVEIS.map((valor) => ({ valor, rotulo: ROTULOS_PAGAMENTO[valor] }));

const formatarCep = (cep: string) => `${cep.slice(0, 5)}-${cep.slice(5)}`;

/**
 * Checkout rápido, sem conta (privado, sem cache: `private, no-store` no proxy.ts). Os itens e os
 * preços vêm do carrinho na API; o frete, da cotação para o CEP do cookie.
 */
export default async function Checkout({ searchParams }: Props) {
  const contexto = await exigirLoja();
  const token = await tokenDoCarrinho();
  if (!token) redirect('/carrinho');
  const carrinho = await lerCarrinho(contexto, token);
  if (carrinho.itens.length === 0) redirect('/carrinho');
  // O pedido nunca sai sem parte dos itens: o comprador ajusta no carrinho antes.
  if (carrinho.itens.some((item) => !item.disponivel)) redirect('/carrinho?erro=sem_saldo');

  const cep = await cepDoCheckout();
  const cotacao = cep ? await cotarFrete(contexto, token, cep) : null;
  const opcao = cotacao?.opcoes[0] ?? null;
  const total = opcao ? carrinho.subtotalCentavos + opcao.valorCentavos : null;
  const erroCep = (await searchParams).erro === 'cep';

  return (
    <div className="checkout__colunas">
      <section className="checkout__resumo" aria-labelledby="resumo-titulo">
        <h1 id="resumo-titulo">Finalizar compra</h1>
        <ul className="checkout__itens">
          {carrinho.itens.map((item) => {
            const unitario = item.precoPromocionalCentavos ?? item.precoCentavos;
            const grade = item.valores.map((v) => v.valor).join(' / ');
            return (
              <li key={item.variacaoId} className="checkout__item">
                <span>
                  {item.quantidade}× {item.produto.nome}
                  {grade ? <span className="aviso"> ({grade})</span> : null}
                </span>
                <span>{formatarCentavos(unitario * item.quantidade)}</span>
              </li>
            );
          })}
        </ul>
        <dl className="checkout__totais">
          <dt>Subtotal</dt>
          <dd>{formatarCentavos(carrinho.subtotalCentavos)}</dd>
          <dt>Frete</dt>
          <dd>
            {opcao
              ? `${formatarCentavos(opcao.valorCentavos)} (${opcao.nome}, até ${opcao.prazoDias} dias úteis)`
              : 'Informe o CEP'}
          </dd>
          {total !== null ? (
            <>
              <dt>Total</dt>
              <dd>
                <strong>{formatarCentavos(total)}</strong>
              </dd>
            </>
          ) : null}
        </dl>
        <p>
          <Link href="/carrinho">Alterar o carrinho</Link>
        </p>
      </section>

      <section className="checkout__dados" aria-label="Entrega e pagamento">
        <form action={definirCepAcao} className="checkout__cep">
          <Campo
            rotulo={cep ? `CEP de entrega: ${formatarCep(cep)}` : 'CEP de entrega'}
            name="cep"
            inputMode="numeric"
            autoComplete="postal-code"
            required
            placeholder={cep ? 'Trocar o CEP' : '00000-000'}
            erro={erroCep ? 'CEP inválido.' : null}
          />
          <Botao type="submit" variante="secundario">
            {cep ? 'Trocar CEP' : 'Calcular frete'}
          </Botao>
        </form>

        {cep && !opcao ? (
          <p className="checkout__alerta" role="alert">
            Não foi possível calcular o frete agora. Tente de novo em instantes.
          </p>
        ) : null}

        {total !== null ? (
          <FormularioCompra
            inicial={estadoInicial(randomUUID(), total)}
            ufs={UFS}
            metodos={METODOS}
          />
        ) : null}
      </section>
    </div>
  );
}
