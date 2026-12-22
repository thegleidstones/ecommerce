import { Botao, formatarCentavos } from '@ecommerce/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { ContatoLoja } from '../../../../componentes/contato-loja';
import { exigirLoja, lerPedido } from '../../../../lib/api-vitrine';
import { tokenDoCarrinho } from '../../../../lib/carrinho';
import { entregaDoPedido, estadoPagamento, segundosAteAtualizar } from '../../../../lib/pedido';
import { simularPagamentoAcao } from './acoes';

export const metadata: Metadata = { title: 'Pedido recebido', robots: { index: false } };

interface Props {
  params: Promise<{ id: string }>;
}

const ROTULOS_STATUS = {
  aguardando_pagamento: 'Aguardando pagamento',
  pago: 'Pago',
  expirado: 'Expirado',
  cancelado: 'Cancelado',
} as const;

/** Prazo do pagamento no horário de Brasília (a loja e o comprador são do Brasil). */
const formatoPrazo = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

/**
 * Pedido do comprador (privado, sem cache). Só abre com o cookie do carrinho que o criou: outro
 * navegador, outra loja ou um id inventado dão a mesma 404. Nada de dado pessoal na página.
 */
export default async function Pedido({ params }: Props) {
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) notFound();
  const contexto = await exigirLoja();
  const token = await tokenDoCarrinho();
  const pedido = token ? await lerPedido(contexto, token, id.data) : null;
  if (!pedido) notFound();
  const agora = Date.now();
  const atualizarEm = segundosAteAtualizar(pedido, agora);
  const estado = estadoPagamento(pedido, agora);
  const entrega = entregaDoPedido(pedido);
  const cartao = pedido.metodoPagamento === 'cartao';
  const botaoSimular = (
    // Só com o provedor de pagamento de teste: nenhum dinheiro de verdade.
    <form action={simularPagamentoAcao} className="pedido__simular">
      <input type="hidden" name="pedidoId" value={pedido.id} />
      <Botao type="submit" variante="secundario">
        Simular pagamento (teste)
      </Botao>
    </form>
  );

  return (
    <section className="pedido">
      <h1>Pedido nº {pedido.numero}</h1>
      <p className="pedido__status">
        <strong>{ROTULOS_STATUS[pedido.status]}</strong>
      </p>
      {/* O React leva o <meta> para o <head>. */}
      {atualizarEm !== null ? <meta httpEquiv="refresh" content={String(atualizarEm)} /> : null}
      {estado?.tipo === 'codigo' ? (
        <div className="pedido__pix">
          <label htmlFor="pix-copia-cola">
            <strong>Pague com Pix copia e cola</strong>
          </label>
          <textarea id="pix-copia-cola" readOnly value={estado.codigo} rows={4} />
          <p className="aviso">
            Copie o código e cole no app do seu banco. Pague até{' '}
            {formatoPrazo.format(new Date(estado.prazo))}. Esta página se atualiza sozinha quando o
            pagamento for confirmado.
          </p>
          {estado.simulavel ? botaoSimular : null}
        </div>
      ) : estado?.tipo === 'fatura' ? (
        <div className="pedido__fatura">
          {estado.url ? (
            // Página do provedor em nova aba (fatura hospedada): nenhum dado de cartão passa pela
            // loja, e esta página continua se atualizando até a confirmação.
            <a
              href={estado.url}
              target="_blank"
              rel="noopener noreferrer"
              className="ui-botao ui-botao--primario ui-botao--largo"
            >
              Pagar com cartão
            </a>
          ) : null}
          <p className="aviso">
            {estado.url ? 'O pagamento abre numa página segura do provedor, em outra aba. ' : null}
            Pague até {formatoPrazo.format(new Date(estado.prazo))}. Esta página se atualiza sozinha
            quando o pagamento for confirmado.
          </p>
          {estado.simulavel ? botaoSimular : null}
        </div>
      ) : estado?.tipo === 'confirmado' ? (
        <p className="pedido__confirmado">
          <strong>Pagamento confirmado.</strong> Obrigado pela compra!
        </p>
      ) : estado?.tipo === 'devolvendo' ? (
        // A devolução pode ter falhado no provedor: o texto não afirma que ela está em andamento.
        <p className="aviso">
          <strong>Devolução ainda não confirmada.</strong> A loja cancelou este pedido e precisa
          devolver o valor pago. Se demorar, fale com a loja.
          {cartao
            ? ' No cartão, depois de confirmada, pode levar até 10 dias úteis para aparecer na fatura.'
            : null}
        </p>
      ) : estado?.tipo === 'devolvido' ? (
        <p className="aviso">
          <strong>Valor devolvido.</strong> A loja cancelou este pedido e o pagamento foi devolvido.
          {cartao
            ? ' No cartão, pode levar até 10 dias úteis, contados da devolução, para aparecer na fatura.'
            : null}
        </p>
      ) : estado?.tipo === 'gerando' ? (
        <p className="aviso">
          {cartao
            ? 'Recebemos seu pedido. O link para pagar com cartão aparece aqui em instantes.'
            : 'Recebemos seu pedido. O código Pix aparece aqui em instantes.'}
        </p>
      ) : estado?.tipo === 'vencido' ? (
        <p className="checkout__alerta">O prazo para pagar este pedido terminou.</p>
      ) : estado?.tipo === 'falhou' ? (
        <p className="checkout__alerta">
          {cartao
            ? 'Não foi possível gerar a cobrança deste pedido. Fale com a loja.'
            : 'Não foi possível gerar o código Pix deste pedido. Fale com a loja.'}
        </p>
      ) : null}
      {entrega ? (
        <section className="pedido__entrega" aria-labelledby="entrega">
          <h2 id="entrega">Entrega</h2>
          <p>
            <strong>{entrega.titulo}</strong>
            {entrega.transportadora ? ` · ${entrega.transportadora}` : null}
          </p>
          {entrega.rastreios.length > 0 ? (
            <>
              <p>
                {entrega.rastreios.length === 1 ? 'Código de rastreio:' : 'Códigos de rastreio:'}
              </p>
              <ul>
                {entrega.rastreios.map(({ codigo, url }) => (
                  <li key={codigo}>
                    {/* noreferrer: o endereço desta página tem o id do pedido. */}
                    <a
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`${codigo} (abre em outra aba)`}
                    >
                      {codigo}
                    </a>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {entrega.aguardandoCodigo ? (
            <p className="aviso">O código de rastreio aparece aqui em até 1 dia útil.</p>
          ) : null}
        </section>
      ) : null}
      <ul className="checkout__itens">
        {pedido.itens.map((item) => (
          <li key={item.variacaoId} className="checkout__item">
            <span>
              {item.quantidade}× {item.produtoNome}
              {item.variacaoDescricao ? (
                <span className="aviso"> ({item.variacaoDescricao})</span>
              ) : null}
            </span>
            <span>{formatarCentavos(item.totalCentavos)}</span>
          </li>
        ))}
      </ul>
      <dl className="checkout__totais">
        <dt>Subtotal</dt>
        <dd>{formatarCentavos(pedido.subtotalCentavos)}</dd>
        <dt>Frete</dt>
        <dd>{formatarCentavos(pedido.freteCentavos)}</dd>
        <dt>Total</dt>
        <dd>
          <strong>{formatarCentavos(pedido.totalCentavos)}</strong>
        </dd>
      </dl>
      <ContatoLoja email={contexto.loja.emailContato} />
      <p>
        <Link href="/">Voltar à loja</Link>
      </p>
    </section>
  );
}
