import { randomUUID } from 'node:crypto';
import { UFS, type MetodoPagamento, type PagamentoVitrineResposta } from '@ecommerce/contratos';
import { Botao, Campo, formatarCentavos } from '@ecommerce/ui';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { cotarFrete, exigirLoja, lerCarrinho, lerPagamento } from '../../../lib/api-vitrine';
import { cepDoCheckout, freteDoCheckout } from '../../../lib/cep-checkout';
import { tokenDoCarrinho } from '../../../lib/carrinho';
import { AVISOS_CHECKOUT, estadoInicial, opcaoMarcada } from '../../../lib/checkout';
import { registrar } from '../../../lib/log';
import { definirCepAcao, escolherFreteAcao } from './acoes';
import { FormularioCompra } from './formulario-compra';

export const metadata: Metadata = { title: 'Finalizar compra', robots: { index: false } };

interface Props {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const ROTULOS_PAGAMENTO: Record<MetodoPagamento, string> = {
  pix: 'Pix',
  cartao: 'Cartão de crédito',
};

const formatarCep = (cep: string) => `${cep.slice(0, 5)}-${cep.slice(5)}`;
const prazo = (dias: number) => (dias === 1 ? 'até 1 dia útil' : `até ${dias} dias úteis`);

/**
 * Checkout rápido, sem conta (privado, sem cache: `private, no-store` no proxy.ts). Os itens e os
 * preços vêm do carrinho na API; o frete, da cotação para o CEP do cookie; as formas de
 * pagamento, da integração ativa da loja (lidas a cada visita, sem cache).
 */
export default async function Checkout({ searchParams }: Props) {
  const contexto = await exigirLoja();
  const token = await tokenDoCarrinho();
  if (!token) redirect('/carrinho');
  const carrinho = await lerCarrinho(contexto, token);
  if (carrinho.itens.length === 0) redirect('/carrinho');
  // O pedido nunca sai sem parte dos itens: o comprador ajusta no carrinho antes.
  if (carrinho.itens.some((item) => !item.disponivel)) redirect('/carrinho?erro=sem_saldo');

  const [cep, escolhida] = await Promise.all([cepDoCheckout(), freteDoCheckout()]);
  // Independentes: em paralelo. Falha ao ler as formas de pagamento mostra o aviso de pagamento
  // indisponível, não a página de erro (nada fica em cache: a próxima visita tenta de novo).
  const [cotacao, { metodos, verificacao }] = await Promise.all([
    cep ? cotarFrete(contexto, token, cep) : null,
    lerPagamento(contexto).catch((): PagamentoVitrineResposta => {
      registrar('warn', 'formas de pagamento indisponíveis no checkout');
      return { metodos: [], verificacao: null };
    }),
  ]);
  // A da escolha, se ainda estiver na cotação; senão a mais barata (a mesma que a API usa).
  const opcoes = cotacao?.opcoes ?? [];
  const opcao = opcaoMarcada(opcoes, escolhida);
  const escolhaSumiu = escolhida !== null && opcoes.length > 0 && opcao?.id !== escolhida;
  const total = opcao ? carrinho.subtotalCentavos + opcao.valorCentavos : null;
  const erroCep = (await searchParams).erro === 'cep';
  const opcoesPagamento = metodos.map((valor) => ({ valor, rotulo: ROTULOS_PAGAMENTO[valor] }));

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
              ? `${formatarCentavos(opcao.valorCentavos)} (${opcao.nome}, ${prazo(opcao.prazoDias)})`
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
          {/* <a>: sair do checkout troca de documento e descarrega o script do desafio anti-robô. */}
          <a href="/carrinho">Alterar o carrinho</a>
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

        {cep && !cotacao ? (
          <p className="checkout__alerta" role="alert">
            {AVISOS_CHECKOUT.frete_fora_do_ar}
          </p>
        ) : null}
        {cotacao && opcoes.length === 0 ? (
          <p className="checkout__alerta" role="alert">
            {AVISOS_CHECKOUT.sem_entrega}
          </p>
        ) : null}

        {opcao ? (
          // Formulário próprio: funciona sem JS e recarrega a página com o total da opção.
          <form action={escolherFreteAcao} className="checkout__cep">
            <fieldset className="checkout__grupo">
              <legend>Entrega</legend>
              {escolhaSumiu ? (
                <p className="checkout__alerta" role="alert">
                  {AVISOS_CHECKOUT.frete_alterado}
                </p>
              ) : null}
              {opcoes.map((o) => (
                <label key={o.id} className="checkout__opcao">
                  <input
                    type="radio"
                    name="opcaoFrete"
                    value={o.id}
                    defaultChecked={o.id === opcao.id}
                  />
                  <span>
                    {o.nome}
                    {o.transportadora ? ` (${o.transportadora})` : ''}, {prazo(o.prazoDias)}:{' '}
                    <strong>{formatarCentavos(o.valorCentavos)}</strong>
                  </span>
                </label>
              ))}
              <Botao type="submit" variante="secundario">
                Usar esta entrega
              </Botao>
            </fieldset>
          </form>
        ) : null}

        {metodos.length === 0 ? (
          <p className="checkout__alerta" role="alert">
            {AVISOS_CHECKOUT.pagamento_indisponivel}
          </p>
        ) : total !== null ? (
          <FormularioCompra
            inicial={estadoInicial(randomUUID(), total, metodos)}
            ufs={UFS}
            metodos={opcoesPagamento}
            verificacao={verificacao}
          />
        ) : null}
      </section>
    </div>
  );
}
