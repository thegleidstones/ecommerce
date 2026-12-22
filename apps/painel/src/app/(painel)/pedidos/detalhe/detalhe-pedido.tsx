'use client';

import {
  type CompraEnvioEntrada,
  type EnvioPainel,
  type OpcaoFrete,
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
import { cancelarPedido, mensagemConflitoCancelamento } from '../../../../lib/cancelamento';
import {
  CLASSE_CONTESTACAO,
  ORIENTACAO_CONTESTACAO,
  ORIENTACAO_ESTORNADO_FORA,
  ORIENTACAO_ESTORNADO_FORA_CANCELADO,
  ROTULO_CONTESTACAO,
  SELO_ESTORNADO_FORA,
} from '../../../../lib/conciliacao';
import {
  cancelarEnvio,
  comprarEnvio,
  envioTerminou,
  imprimirEnvio,
  mensagemConflitoEnvio,
  mensagemErroDoEnvio,
  motivoConflitoEnvio,
  opcoesEnvio,
} from '../../../../lib/envios';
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
  AVISO_EMAIL_PROBLEMA,
  CLASSE_STATUS_PEDIDO,
  ROTULO_METODO_PAGAMENTO,
  ROTULO_STATUS_PAGAMENTO,
  ROTULO_STATUS_PEDIDO,
} from '../../../../lib/textos';
import { useSessao } from '../../../../lib/sessao';
import { CANCELAMENTO_PEDIDO, Cancelamento } from './cancelamento';
import { Envio, OCUPADO_ENVIO } from './envio';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Releitura do detalhe enquanto a devolução (etapa 5, fatia 5b) ou a etiqueta (fatia 8d-b) pedida
 * ao worker não termina.
 */
const INTERVALO_RELEITURA_MS = 3_000;
const PRAZO_RELEITURA_MS = 60_000;

const CLASSE_DEVOLUCAO: Record<SituacaoDevolucao, string> = {
  a_devolver: 'etiqueta etiqueta-alerta',
  devolvendo: 'etiqueta etiqueta-alerta',
  devolvido: 'etiqueta etiqueta-sucesso',
  falhou: 'etiqueta etiqueta-alerta',
};

type Resultado = { tipo: 'sucesso' | 'erro' | 'alerta'; mensagem: string };

const MENSAGEM_EM_ANDAMENTO =
  'A devolução foi pedida e está em andamento; atualize a página mais tarde.';
const MENSAGEM_ENVIO_EM_ANDAMENTO =
  'O pedido ao Melhor Envio está em andamento; atualize a página mais tarde.';

const urlNavegavel = (url: string) => {
  try {
    return ['https:', 'http:'].includes(new URL(url).protocol);
  } catch {
    return false;
  }
};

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
  const avisoEmail = cliente.emailProblema ? AVISO_EMAIL_PROBLEMA[cliente.emailProblema] : null;
  return (
    <section className="secao" aria-labelledby="secao-cliente">
      <h2 id="secao-cliente">Cliente e entrega</h2>
      {avisoEmail ? (
        <Aviso tipo="alerta" titulo={avisoEmail.titulo}>
          <p>{avisoEmail.texto}</p>
        </Aviso>
      ) : null}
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
  // Cotação nova para escolher o serviço da etiqueta (depois de um 409 `servico_obrigatorio`).
  const [opcoesServico, setOpcoesServico] = useState<OpcaoFrete[] | null>(null);
  // A espera da devolução para quando a tela sai ou passa a outro pedido ou loja: cada espera só
  // mexe na tela enquanto a chave em que começou é a vigente.
  const chave = `${loja.id}|${id}`;
  const vigente = useRef<string | null>(chave);
  const imprimindo = useRef(false);
  const topo = useRef<HTMLDivElement>(null);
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
    setOpcoesServico(null);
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

  /**
   * Relê o detalhe a cada 3 s até `terminou` ou o prazo passar. Devolve o detalhe em que terminou,
   * ou null (prazo passou, ou a tela mudou de pedido ou loja).
   */
  async function aguardar(
    de: string,
    terminou: (atual: PedidoDetalhePainel) => boolean,
  ): Promise<PedidoDetalhePainel | null> {
    const limite = Date.now() + PRAZO_RELEITURA_MS;
    while (Date.now() < limite) {
      await esperar(INTERVALO_RELEITURA_MS);
      if (!ativa(de)) return null;
      const atual = await recarregar(de);
      if (!ativa(de)) return null;
      if (terminou(atual)) return atual;
    }
    return null;
  }

  async function aguardarEstorno(de: string, antes: PagamentoPainel) {
    const fim = await aguardar(de, (atual) =>
      estornoTerminou(
        antes,
        atual.pagamentos.find((g) => g.id === antes.id),
      ),
    );
    if (!ativa(de)) return;
    const agora = fim?.pagamentos.find((g) => g.id === antes.id);
    if (!agora) {
      setResultado({ tipo: 'alerta', mensagem: MENSAGEM_EM_ANDAMENTO });
      return;
    }
    setResultado(
      agora.estorno?.estado === 'concluido'
        ? { tipo: 'sucesso', mensagem: 'Devolução concluída. O dinheiro voltou ao comprador.' }
        : {
            tipo: 'erro',
            mensagem: `A devolução falhou: ${mensagemErroEstorno(agora.estorno?.erroCodigo ?? null)}`,
          },
    );
  }

  /** Espera o worker terminar a compra ou o cancelamento e diz o desfecho. */
  async function aguardarEnvio(de: string, antes: EnvioPainel) {
    let agora: EnvioPainel | null = null;
    try {
      const fim = await aguardar(de, (atual) => envioTerminou(antes, atual.envio));
      agora = fim?.envio ?? null;
    } catch {
      // A releitura falhou: o pedido segue no worker; a pessoa atualiza depois.
    }
    if (!ativa(de)) return;
    if (!agora) {
      setResultado({ tipo: 'alerta', mensagem: MENSAGEM_ENVIO_EM_ANDAMENTO });
      // O erro vem antes: o cancelamento recusado devolve o envio a `gerado`, com o código.
    } else if (agora.estado === 'falhou' || agora.erroCodigo) {
      setResultado({
        tipo: 'erro',
        mensagem: `${antes.estado === 'solicitado' ? 'A compra falhou' : 'O cancelamento falhou'}: ${mensagemErroDoEnvio(agora)}`,
      });
    } else if (agora.estado === 'gerado') {
      setResultado({ tipo: 'sucesso', mensagem: 'Etiqueta pronta para imprimir.' });
    } else if (agora.estado === 'cancelado') {
      setResultado({ tipo: 'sucesso', mensagem: 'Etiquetas canceladas.' });
    } else if (
      agora.estado === 'postado' ||
      agora.estado === 'entregue' ||
      agora.estado === 'nao_entregue'
    ) {
      setResultado({ tipo: 'alerta', mensagem: 'A etiqueta já foi postada.' });
    } else {
      setResultado({ tipo: 'alerta', mensagem: MENSAGEM_ENVIO_EM_ANDAMENTO });
    }
  }

  /** 409 das rotas de envio: diz o motivo e relê o detalhe. */
  async function conflitoEnvio(de: string, corpo: unknown) {
    setResultado({ tipo: 'erro', mensagem: mensagemConflitoEnvio(corpo) });
    await recarregar(de).catch(() => undefined);
  }

  async function carregarOpcoesServico(de: string) {
    try {
      const { opcoes } = await opcoesEnvio(apiLoja, id);
      if (ativa(de)) setOpcoesServico(opcoes);
    } catch (falha) {
      if (!ativa(de)) return;
      setOpcoesServico(null);
      if (falha instanceof ErroApi && falha.status === 503) {
        setResultado({
          tipo: 'erro',
          mensagem:
            'O Melhor Envio não respondeu à cotação agora. Tente de novo em alguns minutos.',
        });
      } else if (falha instanceof ErroApi && falha.status === 409) {
        await conflitoEnvio(de, falha.corpo);
      } else {
        setResultado({ tipo: 'erro', mensagem: mensagemDeErro(falha) });
      }
    }
  }

  /** Troca o envio na tela pelo que a API devolveu no 202. */
  function trocarEnvio(envio: EnvioPainel) {
    setPedido((atual) => (atual ? { ...atual, envio } : atual));
  }

  async function comprar(corpo: CompraEnvioEntrada) {
    const de = chave;
    setResultado(null);
    setOcupado(OCUPADO_ENVIO.compra);
    try {
      const envio = await comprarEnvio(apiLoja, id, corpo);
      if (!ativa(de)) return;
      setOpcoesServico(null);
      trocarEnvio(envio);
      setResultado({ tipo: 'alerta', mensagem: 'Compra pedida. Aguardando o Melhor Envio…' });
      await aguardarEnvio(de, envio);
    } catch (falha) {
      if (!ativa(de)) return;
      if (falha instanceof ErroApi && falha.status === 409) {
        const motivo = motivoConflitoEnvio(falha.corpo);
        if (motivo === 'servico_obrigatorio' || motivo === 'servico_indisponivel') {
          setResultado({ tipo: 'alerta', mensagem: mensagemConflitoEnvio(falha.corpo) });
          await carregarOpcoesServico(de);
        } else {
          await conflitoEnvio(de, falha.corpo);
        }
      } else {
        setResultado({ tipo: 'erro', mensagem: mensagemDeErro(falha) });
      }
    } finally {
      if (ativa(de)) setOcupado(null);
    }
  }

  /**
   * A aba abre já no clique (senão o bloqueador de janelas barra a que abre depois da resposta),
   * sem ligação com esta página; a URL vem na hora e não é guardada.
   */
  async function imprimir() {
    // Trava síncrona: o botão só fica desabilitado no próximo render (clique duplo abriria 2 abas).
    if (imprimindo.current) return;
    const de = chave;
    setResultado(null);
    const aba = window.open('', '_blank');
    if (!aba) {
      setResultado({
        tipo: 'erro',
        mensagem: 'O navegador bloqueou a nova aba. Permita janelas deste site e tente de novo.',
      });
      return;
    }
    aba.opener = null;
    imprimindo.current = true;
    setOcupado(OCUPADO_ENVIO.impressao);
    try {
      const { url } = await imprimirEnvio(apiLoja, id);
      // A aba vazia tem a origem do painel: só http(s) entra nela (a API já confere o host).
      if (!urlNavegavel(url))
        throw new ErroApi('contrato', 0, undefined, 'URL de impressão inválida.');
      aba.location.replace(url);
    } catch (falha) {
      aba.close();
      if (!ativa(de)) return;
      if (falha instanceof ErroApi && falha.status === 409) {
        await conflitoEnvio(de, falha.corpo);
      } else {
        setResultado({ tipo: 'erro', mensagem: mensagemDeErro(falha) });
      }
    } finally {
      imprimindo.current = false;
      if (ativa(de)) setOcupado(null);
    }
  }

  async function cancelarEtiquetas() {
    const de = chave;
    setResultado(null);
    setOcupado(OCUPADO_ENVIO.cancelamento);
    try {
      const envio = await cancelarEnvio(apiLoja, id);
      if (!ativa(de)) return;
      setConfirmando(null);
      trocarEnvio(envio);
      setResultado({
        tipo: 'alerta',
        mensagem: 'Cancelamento pedido. Aguardando o Melhor Envio…',
      });
      await aguardarEnvio(de, envio);
    } catch (falha) {
      if (!ativa(de)) return;
      setConfirmando(null);
      if (falha instanceof ErroApi && falha.status === 409) {
        await conflitoEnvio(de, falha.corpo);
      } else {
        setResultado({ tipo: 'erro', mensagem: mensagemDeErro(falha) });
      }
    } finally {
      if (ativa(de)) setOcupado(null);
    }
  }

  /** O pedido sai cancelado na hora; os botões ficam travados até a devolução do dinheiro terminar. */
  async function cancelar() {
    const de = chave;
    setResultado(null);
    setOcupado(CANCELAMENTO_PEDIDO);
    try {
      const atualizado = await cancelarPedido(apiLoja, id);
      if (!ativa(de)) return;
      setConfirmando(null);
      setPedido(atualizado);
      const devolucao = atualizado.pagamentos.find((g) => g.divergencia === 'pedido_cancelado');
      const feito = 'Pedido cancelado, e os itens voltaram ao estoque.';
      if (devolucao?.estorno?.estado === 'solicitado') {
        setResultado({
          tipo: 'alerta',
          mensagem: `${feito} Devolução pedida. Aguardando o provedor…`,
        });
      } else if (devolucao?.estorno?.estado === 'falhou') {
        // O worker pode terminar antes de a resposta ser montada.
        setResultado({
          tipo: 'erro',
          mensagem: `${feito} A devolução falhou: ${mensagemErroEstorno(devolucao.estorno.erroCodigo)}`,
        });
      } else {
        setResultado({ tipo: 'sucesso', mensagem: feito });
      }
      // A seção some e o botão ficava no fim da página: leva a pessoa ao resultado.
      topo.current?.focus();
      if (devolucao?.estorno?.estado !== 'solicitado') return;
      try {
        await aguardarEstorno(de, devolucao);
      } catch {
        // A releitura falhou: a devolução segue no worker; a pessoa atualiza depois.
        if (ativa(de)) setResultado({ tipo: 'alerta', mensagem: MENSAGEM_EM_ANDAMENTO });
      }
    } catch (falha) {
      if (!ativa(de)) return;
      setConfirmando(null);
      topo.current?.focus();
      setResultado({
        tipo: 'erro',
        mensagem:
          falha instanceof ErroApi && falha.status === 409
            ? mensagemConflitoCancelamento(falha.corpo)
            : mensagemDeErro(falha),
      });
      // Em qualquer erro: a resposta pode ter se perdido com o pedido já cancelado.
      await recarregar(de).catch(() => undefined);
    } finally {
      if (ativa(de)) setOcupado(null);
    }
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
  const aDevolver = pedido.pagamentos
    .map(situacaoDevolucao)
    .filter((s) => s !== null && s !== 'devolvido');
  // Devolução já pedida: ninguém precisa fazer nada além de esperar.
  const soEsperar = aDevolver.length > 0 && aDevolver.every((s) => s === 'devolvendo');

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
            {pedido.status === 'cancelado' && pedido.pagoEm
              ? 'O pedido foi cancelado depois de pago.'
              : 'O comprador pagou e o pedido não pôde ser pago.'}{' '}
            {soEsperar ? 'A devolução já foi pedida ao provedor.' : 'O dinheiro precisa voltar.'}
            {soEsperar || podeEstornar ? null : ' Só o dono da loja pode devolver.'}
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
          <p>
            {pedido.status === 'cancelado'
              ? ORIENTACAO_ESTORNADO_FORA_CANCELADO
              : ORIENTACAO_ESTORNADO_FORA}
          </p>
        </Aviso>
      ) : null}
      <div aria-live="polite" ref={topo} tabIndex={-1}>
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
      <Envio
        pedido={pedido}
        podeGerir={pode('envios.gerir')}
        ocupado={ocupado}
        confirmando={confirmando}
        opcoes={opcoesServico}
        aoComprar={(corpo) => void comprar(corpo)}
        aoImprimir={() => void imprimir()}
        aoPedirConfirmacao={setConfirmando}
        aoCancelar={() => void cancelarEtiquetas()}
      />
      <Cliente pedido={pedido} />
      <Cancelamento
        pedido={pedido}
        podeCancelar={pode('pedidos.cancelar')}
        ocupado={ocupado}
        confirmando={confirmando}
        aoPedirConfirmacao={setConfirmando}
        aoCancelar={() => void cancelar()}
      />
    </>
  );
}
