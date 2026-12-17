import { formatarCentavos } from '@ecommerce/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { exigirLoja, lerPedido } from '../../../../lib/api-vitrine';
import { tokenDoCarrinho } from '../../../../lib/carrinho';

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

  return (
    <section className="pedido">
      <h1>Pedido nº {pedido.numero}</h1>
      <p className="pedido__status">
        <strong>{ROTULOS_STATUS[pedido.status]}</strong>
      </p>
      {pedido.status === 'aguardando_pagamento' ? (
        <p className="aviso">
          Recebemos seu pedido. As instruções de pagamento aparecem aqui em breve.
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
