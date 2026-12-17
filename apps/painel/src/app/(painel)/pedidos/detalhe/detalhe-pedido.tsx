'use client';

import { type PedidoDetalhePainel, pedidoDetalhePainelSchema } from '@ecommerce/contratos';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Aviso, Carregando } from '../../../../componentes/aviso';
import { api, ErroApi, mensagemDeErro } from '../../../../lib/api';
import {
  formatarCep,
  formatarDataHora,
  formatarNumero,
  formatarReais,
  formatarTelefone,
} from '../../../../lib/formatos';
import {
  CLASSE_STATUS_PEDIDO,
  ROTULO_METODO_PAGAMENTO,
  ROTULO_STATUS_PAGAMENTO,
  ROTULO_STATUS_PEDIDO,
} from '../../../../lib/textos';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function Voltar() {
  return <Link href="/pedidos">Voltar para os pedidos</Link>;
}

function Itens({ pedido }: { pedido: PedidoDetalhePainel }) {
  return (
    <section className="secao" aria-labelledby="secao-itens">
      <h2 id="secao-itens">Itens</h2>
      <ul className="cartoes">
        {pedido.itens.map((item) => (
          <li key={item.variacaoId} className="cartao">
            <strong>{item.produtoNome}</strong>
            <dl>
              {item.variacaoDescricao ? (
                <>
                  <dt>Variação</dt>
                  <dd>{item.variacaoDescricao}</dd>
                </>
              ) : null}
              {item.sku ? (
                <>
                  <dt>SKU</dt>
                  <dd>{item.sku}</dd>
                </>
              ) : null}
              <dt>Quantidade</dt>
              <dd>
                {formatarNumero(item.quantidade)} × {formatarReais(item.precoUnitarioCentavos)}
              </dd>
              <dt>Total</dt>
              <dd>{formatarReais(item.totalCentavos)}</dd>
            </dl>
          </li>
        ))}
      </ul>
      <div className="cartao">
        <dl style={{ marginTop: 0 }}>
          <dt>Subtotal</dt>
          <dd>{formatarReais(pedido.subtotalCentavos)}</dd>
          <dt>Frete</dt>
          <dd>{formatarReais(pedido.freteCentavos)}</dd>
          <dt>
            <strong>Total</strong>
          </dt>
          <dd>
            <strong>{formatarReais(pedido.totalCentavos)}</strong>
          </dd>
        </dl>
      </div>
    </section>
  );
}

function Pagamento({ pedido }: { pedido: PedidoDetalhePainel }) {
  return (
    <section className="secao" aria-labelledby="secao-pagamento">
      <h2 id="secao-pagamento">Pagamento</h2>
      <p>
        Forma: {ROTULO_METODO_PAGAMENTO[pedido.metodoPagamento]}
        {pedido.pagoEm ? ` · pago em ${formatarDataHora(pedido.pagoEm)}` : null}
      </p>
      {pedido.pagamentos.length === 0 ? (
        <p>Nenhuma cobrança gerada ainda.</p>
      ) : (
        <ul className="cartoes" aria-label="Cobranças">
          {pedido.pagamentos.map((pagamento, indice) => (
            <li key={indice} className="cartao">
              <dl>
                <dt>Status</dt>
                <dd>{ROTULO_STATUS_PAGAMENTO[pagamento.status]}</dd>
                <dt>Valor</dt>
                <dd>{formatarReais(pagamento.valorCentavos)}</dd>
                {pagamento.expiraEm ? (
                  <>
                    <dt>Vence em</dt>
                    <dd>{formatarDataHora(pagamento.expiraEm)}</dd>
                  </>
                ) : null}
                <dt>Atualizado em</dt>
                <dd>{formatarDataHora(pagamento.atualizadoEm)}</dd>
              </dl>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Cliente({ pedido }: { pedido: PedidoDetalhePainel }) {
  const { cliente, enderecoEntrega: e } = pedido;
  return (
    <section className="secao" aria-labelledby="secao-cliente">
      <h2 id="secao-cliente">Cliente e entrega</h2>
      <div className="cartao">
        <dl style={{ marginTop: 0 }}>
          <dt>Nome</dt>
          <dd>{cliente.nome}</dd>
          <dt>E-mail</dt>
          <dd>{cliente.email}</dd>
          <dt>Telefone</dt>
          <dd>{formatarTelefone(cliente.telefone)}</dd>
          <dt>CPF</dt>
          <dd>{cliente.cpfMascarado}</dd>
          <dt>Endereço</dt>
          <dd>
            {e.logradouro}, {e.numero}
            {e.complemento ? ` - ${e.complemento}` : null}
            <br />
            {e.bairro} · {e.cidade}/{e.uf}
            <br />
            CEP {formatarCep(e.cep)}
          </dd>
        </dl>
      </div>
    </section>
  );
}

export function DetalhePedido() {
  const id = useSearchParams().get('id') ?? '';
  const [pedido, setPedido] = useState<PedidoDetalhePainel | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    if (!UUID.test(id)) return;
    const controle = new AbortController();
    setPedido(null);
    setErro(null);
    api
      .requisitar(`/painel/pedidos/${id}`, pedidoDetalhePainelSchema, { sinal: controle.signal })
      .then(setPedido)
      .catch((falha: unknown) => {
        if (controle.signal.aborted) return;
        setErro(
          falha instanceof ErroApi && falha.status === 404
            ? 'Pedido não encontrado.'
            : mensagemDeErro(falha),
        );
      });
    return () => controle.abort();
  }, [id]);

  if (!UUID.test(id) || erro) {
    return (
      <Aviso tipo="erro">
        {UUID.test(id) ? erro : 'Pedido não encontrado.'} <Voltar />.
      </Aviso>
    );
  }
  if (!pedido) return <Carregando />;

  return (
    <>
      <p>
        <Voltar />
      </p>
      <div className="cabecalho-pagina">
        <h1>Pedido {pedido.numero}</h1>
        <span className={CLASSE_STATUS_PEDIDO[pedido.status]}>
          {ROTULO_STATUS_PEDIDO[pedido.status]}
        </span>
      </div>
      <p>
        Feito em {formatarDataHora(pedido.criadoEm)}
        {pedido.encerradoEm
          ? ` · ${ROTULO_STATUS_PEDIDO[pedido.status].toLowerCase()} em ${formatarDataHora(pedido.encerradoEm)}`
          : null}
      </p>
      <Itens pedido={pedido} />
      <Pagamento pedido={pedido} />
      <Cliente pedido={pedido} />
    </>
  );
}
