'use client';

import {
  type PagamentoPainel,
  type PedidoDetalhePainel,
  pedidoDetalhePainelSchema,
} from '@ecommerce/contratos';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Aviso, Carregando } from '../../../../componentes/aviso';
import { Botao } from '../../../../componentes/botao';
import { type ClienteApi, clienteDaLoja, ErroApi, mensagemDeErro } from '../../../../lib/api';
import {
  CLASSE_CONTESTACAO,
  ORIENTACAO_CONTESTACAO,
  ORIENTACAO_ESTORNADO_FORA,
  ROTULO_CONTESTACAO,
  SELO_ESTORNADO_FORA,
} from '../../../../lib/conciliacao';
import {
  estornarPagamento,
  estornoTerminou,
  mensagemConflitoEstorno,
  mensagemErroEstorno,
  ROTULO_DEVOLUCAO,
  ROTULO_DIVERGENCIA,
  type SituacaoDevolucao,
  situacaoDevolucao,
  valorADevolver,
} from '../../../../lib/estornos';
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
import { useSessao } from '../../../../lib/sessao';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Releitura do detalhe enquanto a devolução pedida não termina (etapa 5, fatia 5b). */
const INTERVALO_ESTORNO_MS = 3_000;
const PRAZO_ESTORNO_MS = 60_000;

const CLASSE_DEVOLUCAO: Record<SituacaoDevolucao, string> = {
  a_devolver: 'etiqueta etiqueta-alerta',
  devolvendo: 'etiqueta etiqueta-alerta',
  devolvido: 'etiqueta etiqueta-sucesso',
  falhou: 'etiqueta etiqueta-alerta',
};

type Resultado = { tipo: 'sucesso' | 'erro' | 'alerta'; mensagem: string };

const MENSAGEM_EM_ANDAMENTO =
  'A devolução foi pedida e está em andamento; atualize a página mais tarde.';

const esperar = (ms: number) => new Promise((resolver) => setTimeout(resolver, ms));

const carregarDetalhe = (cliente: ClienteApi, id: string, sinal?: AbortSignal) =>
  cliente.requisitar(`/painel/pedidos/${id}`, pedidoDetalhePainelSchema, { sinal });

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

interface PropsPagamento {
  pedido: PedidoDetalhePainel;
  podeEstornar: boolean;
  confirmando: string | null;
  ocupado: string | null;
  aoPedirConfirmacao: (pagamentoId: string | null) => void;
  aoEstornar: (pagamentoId: string) => void;
}

function Pagamento({ pedido, ...props }: PropsPagamento) {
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
          {pedido.pagamentos.map((pagamento) => (
            <CartaoPagamento key={pagamento.id} pagamento={pagamento} {...props} />
          ))}
        </ul>
      )}
    </section>
  );
}

function CartaoPagamento({
  pagamento,
  podeEstornar,
  confirmando,
  ocupado,
  aoPedirConfirmacao,
  aoEstornar,
}: Omit<PropsPagamento, 'pedido'> & { pagamento: PagamentoPainel }) {
  const situacao = situacaoDevolucao(pagamento);
  const valor = formatarReais(valorADevolver(pagamento));
  const emConfirmacao = confirmando === pagamento.id;
  const idTitulo = `pagamento-${pagamento.id}`;
  // Topo com selos: divergência (fatia 5b) e conciliação (contestação e estorno por fora; fatia 6b).
  const comTopo = Boolean(situacao || pagamento.contestacao || pagamento.estornadoForaEm);
  return (
    <li className="cartao" aria-labelledby={comTopo ? idTitulo : undefined}>
      {comTopo ? (
        <div className="integracao-topo">
          <strong id={idTitulo}>
            {pagamento.divergencia
              ? ROTULO_DIVERGENCIA[pagamento.divergencia]
              : ROTULO_METODO_PAGAMENTO[pagamento.metodo]}
          </strong>
          <span className="linha" style={{ gap: 'var(--espaco-1)', flexWrap: 'wrap' }}>
            {situacao ? (
              <span className={CLASSE_DEVOLUCAO[situacao]}>{ROTULO_DEVOLUCAO[situacao]}</span>
            ) : null}
            {pagamento.contestacao ? (
              <span className={CLASSE_CONTESTACAO[pagamento.contestacao]}>
                {ROTULO_CONTESTACAO[pagamento.contestacao]}
              </span>
            ) : null}
            {pagamento.estornadoForaEm ? (
              <span className="etiqueta etiqueta-alerta">{SELO_ESTORNADO_FORA}</span>
            ) : null}
          </span>
        </div>
      ) : null}
      <dl>
        <dt>Status</dt>
        <dd>{ROTULO_STATUS_PAGAMENTO[pagamento.status]}</dd>
        {situacao ? (
          <>
            <dt>Cobrado</dt>
            <dd>{formatarReais(pagamento.valorCentavos)}</dd>
            <dt>Recebido</dt>
            <dd>{valor}</dd>
          </>
        ) : (
          <>
            <dt>Valor</dt>
            <dd>{formatarReais(pagamento.valorCentavos)}</dd>
          </>
        )}
        {pagamento.expiraEm && !situacao ? (
          <>
            <dt>Vence em</dt>
            <dd>{formatarDataHora(pagamento.expiraEm)}</dd>
          </>
        ) : null}
        {pagamento.estorno ? (
          <>
            <dt>Devolução pedida em</dt>
            <dd>{formatarDataHora(pagamento.estorno.solicitadoEm)}</dd>
          </>
        ) : null}
        {pagamento.contestacaoEm ? (
          <>
            <dt>Contestado em</dt>
            <dd>{formatarDataHora(pagamento.contestacaoEm)}</dd>
          </>
        ) : null}
        {pagamento.estornadoForaEm ? (
          <>
            <dt>Estornado no provedor em</dt>
            <dd>{formatarDataHora(pagamento.estornadoForaEm)}</dd>
          </>
        ) : null}
        <dt>Atualizado em</dt>
        <dd>{formatarDataHora(pagamento.atualizadoEm)}</dd>
      </dl>
      {situacao === 'falhou' ? (
        <Aviso tipo="erro">{mensagemErroEstorno(pagamento.estorno?.erroCodigo ?? null)}</Aviso>
      ) : null}
      {pagamento.estornavel && podeEstornar ? (
        emConfirmacao ? (
          <div className="pilha">
            <p>
              Devolver {valor} ao comprador? Volta o valor recebido inteiro, pelo provedor do
              pagamento, e a devolução não se desfaz.
            </p>
            <div className="linha">
              <Botao
                variante="perigo"
                ocupado={ocupado === pagamento.id}
                disabled={ocupado !== null}
                onClick={() => aoEstornar(pagamento.id)}
              >
                Confirmar devolução
              </Botao>
              <Botao disabled={ocupado !== null} onClick={() => aoPedirConfirmacao(null)}>
                Cancelar
              </Botao>
            </div>
          </div>
        ) : (
          <div className="linha">
            <Botao
              variante="primario"
              disabled={ocupado !== null}
              onClick={() => aoPedirConfirmacao(pagamento.id)}
            >
              Devolver {valor} ao comprador
            </Botao>
          </div>
        )
      ) : null}
    </li>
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
  const { loja, pode } = useSessao();
  // Leitura e ação presas à loja da sessão (como em Integrações).
  const apiLoja = useMemo(() => clienteDaLoja(loja.id), [loja.id]);
  const [pedido, setPedido] = useState<PedidoDetalhePainel | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [resultado, setResultado] = useState<Resultado | null>(null);
  const [confirmando, setConfirmando] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);
  // A espera da devolução para quando a tela sai ou passa a outro pedido ou loja: cada espera só
  // mexe na tela enquanto a chave em que começou é a vigente.
  const chave = `${loja.id}|${id}`;
  const vigente = useRef<string | null>(chave);
  useEffect(() => {
    vigente.current = chave;
    return () => {
      vigente.current = null;
    };
  }, [chave]);
  const ativa = (de: string) => vigente.current === de;

  useEffect(() => {
    if (!UUID.test(id)) return;
    const controle = new AbortController();
    setPedido(null);
    setErro(null);
    setResultado(null);
    setConfirmando(null);
    setOcupado(null);
    carregarDetalhe(apiLoja, id, controle.signal)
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
  }, [apiLoja, id]);

  async function recarregar(de: string) {
    const atual = await carregarDetalhe(apiLoja, id);
    if (ativa(de)) setPedido(atual);
    return atual;
  }

  /** Relê o detalhe a cada 3 s até a devolução terminar ou o prazo passar. */
  async function aguardarEstorno(de: string, antes: PagamentoPainel) {
    const limite = Date.now() + PRAZO_ESTORNO_MS;
    while (Date.now() < limite) {
      await esperar(INTERVALO_ESTORNO_MS);
      if (!ativa(de)) return;
      const atual = await recarregar(de);
      if (!ativa(de)) return;
      const agora = atual.pagamentos.find((g) => g.id === antes.id);
      if (estornoTerminou(antes, agora)) {
        setResultado(
          agora!.estorno?.estado === 'concluido'
            ? { tipo: 'sucesso', mensagem: 'Devolução concluída. O dinheiro voltou ao comprador.' }
            : {
                tipo: 'erro',
                mensagem: `A devolução falhou: ${mensagemErroEstorno(agora!.estorno?.erroCodigo ?? null)}`,
              },
        );
        return;
      }
    }
    if (ativa(de)) setResultado({ tipo: 'alerta', mensagem: MENSAGEM_EM_ANDAMENTO });
  }

  /** Os botões ficam travados até a devolução terminar ou a espera acabar. */
  async function estornar(pagamentoId: string) {
    const de = chave;
    setResultado(null);
    setOcupado(pagamentoId);
    try {
      const atualizado = await estornarPagamento(apiLoja, id, pagamentoId);
      if (!ativa(de)) return;
      setConfirmando(null);
      setPedido((atual) =>
        atual
          ? {
              ...atual,
              pagamentos: atual.pagamentos.map((g) => (g.id === atualizado.id ? atualizado : g)),
            }
          : atual,
      );
      setResultado({ tipo: 'alerta', mensagem: 'Devolução pedida. Aguardando o provedor…' });
      try {
        await aguardarEstorno(de, atualizado);
      } catch {
        // A releitura falhou: a devolução segue no worker; a pessoa atualiza depois.
        if (ativa(de)) setResultado({ tipo: 'alerta', mensagem: MENSAGEM_EM_ANDAMENTO });
      }
    } catch (falha) {
      if (!ativa(de)) return;
      setConfirmando(null);
      if (falha instanceof ErroApi && falha.status === 409) {
        setResultado({ tipo: 'erro', mensagem: mensagemConflitoEstorno(falha.corpo) });
        await recarregar(de).catch(() => undefined);
      } else {
        setResultado({ tipo: 'erro', mensagem: mensagemDeErro(falha) });
      }
    } finally {
      if (ativa(de)) setOcupado(null);
    }
  }

  if (!UUID.test(id) || erro) {
    return (
      <Aviso tipo="erro">
        {UUID.test(id) ? erro : 'Pedido não encontrado.'} <Voltar />.
      </Aviso>
    );
  }
  if (!pedido) return <Carregando />;

  const podeEstornar = pode('pagamentos.estornar');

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
      {pedido.aDevolver ? (
        <Aviso tipo="alerta" titulo="Dinheiro a devolver ao comprador.">
          <p>
            O comprador pagou e o pedido não pôde ser pago. O dinheiro precisa voltar.
            {podeEstornar ? null : ' Só o dono da loja pode devolver.'}
          </p>
        </Aviso>
      ) : null}
      {pedido.contestacaoAberta ? (
        <Aviso tipo="alerta" titulo="Compra contestada pelo comprador.">
          <p>{ORIENTACAO_CONTESTACAO}</p>
        </Aviso>
      ) : null}
      {pedido.estornadoFora ? (
        <Aviso tipo="alerta" titulo="Pagamento estornado no provedor.">
          <p>{ORIENTACAO_ESTORNADO_FORA}</p>
        </Aviso>
      ) : null}
      <div aria-live="polite">
        {resultado ? <Aviso tipo={resultado.tipo}>{resultado.mensagem}</Aviso> : null}
      </div>
      <Itens pedido={pedido} />
      <Pagamento
        pedido={pedido}
        podeEstornar={podeEstornar}
        confirmando={confirmando}
        ocupado={ocupado}
        aoPedirConfirmacao={setConfirmando}
        aoEstornar={(pagamentoId) => void estornar(pagamentoId)}
      />
      <Cliente pedido={pedido} />
    </>
  );
}
