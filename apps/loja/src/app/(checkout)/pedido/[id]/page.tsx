import { Botao, formatarCentavos } from '@ecommerce/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { exigirLoja, lerPedido } from '../../../../lib/api-vitrine';
import { tokenDoCarrinho } from '../../../../lib/carrinho';
import { estadoPix, segundosAteAtualizar } from '../../../../lib/pedido';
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

/** Prazo do Pix no horário de Brasília (a loja e o comprador são do Brasil). */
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
  const pix = estadoPix(pedido, agora);

  return (
    <section className="pedido">
      <h1>Pedido nº {pedido.numero}</h1>
      <p className="pedido__status">
        <strong>{ROTULOS_STATUS[pedido.status]}</strong>
      </p>
      {/* O React leva o <meta> para o <head>. */}
      {atualizarEm !== null ? <meta httpEquiv="refresh" content={String(atualizarEm)} /> : null}
      {pix?.tipo === 'codigo' ? (
        <div className="pedido__pix">
          <label htmlFor="pix-copia-cola">
            <strong>Pague com Pix copia e cola</strong>
          </label>
          <textarea id="pix-copia-cola" readOnly value={pix.codigo} rows={4} />
          <p className="aviso">
            Copie o código e cole no app do seu banco. Pague até{' '}
            {formatoPrazo.format(new Date(pix.prazo))}. Esta página se atualiza sozinha quando o
            pagamento for confirmado.
          </p>
          {pix.simulavel ? (
            // Só com o provedor de pagamento de teste: nenhum dinheiro de verdade.
            <form action={simularPagamentoAcao} className="pedido__simular">
              <input type="hidden" name="pedidoId" value={pedido.id} />
              <Botao type="submit" variante="secundario">
                Simular pagamento (teste)
              </Botao>
            </form>
          ) : null}
        </div>
      ) : pix?.tipo === 'confirmado' ? (
        <p className="pedido__confirmado">
          <strong>Pagamento confirmado.</strong> Obrigado pela compra!
        </p>
      ) : pix?.tipo === 'gerando' ? (
        <p className="aviso">Recebemos seu pedido. O código Pix aparece aqui em instantes.</p>
      ) : pix?.tipo === 'vencido' ? (
        <p className="checkout__alerta">O prazo para pagar este pedido terminou.</p>
      ) : pix?.tipo === 'falhou' ? (
        <p className="checkout__alerta">
          Não foi possível gerar o código Pix deste pedido. Fale com a loja.
        </p>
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
      <p>
        <Link href="/">Voltar à loja</Link>
      </p>
    </section>
  );
}
