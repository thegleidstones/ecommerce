'use client';

import {
  type ListaPedidosPainelResposta,
  listaPedidosPainelRespostaSchema,
  type PedidoResumoPainel,
  statusPedidoSchema,
} from '@ecommerce/contratos';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { type FormEvent, useEffect, useState } from 'react';
import { Aviso, Carregando } from '../../../componentes/aviso';
import { Botao } from '../../../componentes/botao';
import { Campo } from '../../../componentes/campo';
import { ListaCartoes } from '../../../componentes/lista-cartoes';
import { Paginacao } from '../../../componentes/paginacao';
import { api, mensagemDeErro } from '../../../lib/api';
import {
  SELO_CONTESTADO,
  SELO_ESTORNADO_FORA,
  textoFaixaContestacoes,
} from '../../../lib/conciliacao';
import { CLASSE_ESTADO_ENVIO, SELO_ENVIO } from '../../../lib/envios';
import { formatarDataHora, formatarNumero, formatarReais } from '../../../lib/formatos';
import { CLASSE_STATUS_PEDIDO, ROTULO_STATUS_PEDIDO } from '../../../lib/textos';

const POR_PAGINA = 20;
const DIA = /^\d{4}-\d{2}-\d{2}$/;

interface Filtros {
  status?: string;
  numero?: string;
  de?: string;
  ate?: string;
  aDevolver?: string;
  problemaPagamento?: string;
  aEnviar?: string;
  pagina?: number;
}

/** Filtros na query string: o link da lista filtrada pode ser guardado e compartilhado. */
function lerConsulta(parametros: URLSearchParams) {
  const status = statusPedidoSchema.safeParse(parametros.get('status'));
  const numero = Number(parametros.get('numero'));
  const pagina = Number(parametros.get('pagina'));
  const dia = (nome: string) => {
    const valor = parametros.get(nome) ?? '';
    return DIA.test(valor) ? valor : undefined;
  };
  return {
    status: status.success ? status.data : undefined,
    numero: Number.isInteger(numero) && numero > 0 ? numero : undefined,
    de: dia('de'),
    ate: dia('ate'),
    aDevolver: parametros.get('aDevolver') === 'true' ? true : undefined,
    problemaPagamento: parametros.get('problemaPagamento') === 'true' ? true : undefined,
    aEnviar: parametros.get('aEnviar') === 'true' ? true : undefined,
    pagina: Number.isInteger(pagina) && pagina > 0 ? pagina : 1,
  };
}

/** Texto da lista vazia: específico só quando há um único filtro ligado. */
function textoVazio(consulta: ReturnType<typeof lerConsulta>): string {
  const { aDevolver, problemaPagamento, aEnviar, status, numero, de, ate } = consulta;
  const ligados = [aDevolver, problemaPagamento, aEnviar, status, numero, de, ate].filter(Boolean);
  if (ligados.length === 0) return 'Nenhum pedido ainda.';
  if (ligados.length === 1) {
    if (aDevolver) return 'Nenhum pedido com dinheiro a devolver.';
    if (problemaPagamento) return 'Nenhum pedido com problema no pagamento.';
    if (aEnviar) return 'Nenhum pedido a enviar.';
  }
  return 'Nenhum pedido encontrado.';
}

function SeloStatus({
  pedido,
}: {
  pedido: Pick<
    PedidoResumoPainel,
    'status' | 'aDevolver' | 'contestacaoAberta' | 'estornadoFora' | 'envioEstado'
  >;
}) {
  const seloEnvio = pedido.envioEstado ? SELO_ENVIO[pedido.envioEstado] : null;
  return (
    <span
      className="linha"
      style={{ gap: 'var(--espaco-1)', alignItems: 'center', flexWrap: 'wrap' }}
    >
      <span className={CLASSE_STATUS_PEDIDO[pedido.status]}>
        {ROTULO_STATUS_PEDIDO[pedido.status]}
      </span>
      {pedido.envioEstado && seloEnvio ? (
        <span className={CLASSE_ESTADO_ENVIO[pedido.envioEstado]}>{seloEnvio}</span>
      ) : null}
      {pedido.aDevolver ? <span className="etiqueta etiqueta-alerta">A devolver</span> : null}
      {pedido.contestacaoAberta ? (
        <span className="etiqueta etiqueta-alerta">{SELO_CONTESTADO}</span>
      ) : null}
      {pedido.estornadoFora ? (
        <span className="etiqueta etiqueta-alerta">{SELO_ESTORNADO_FORA}</span>
      ) : null}
    </span>
  );
}

function LinkPedido({ pedido }: { pedido: PedidoResumoPainel }) {
  return <Link href={`/pedidos/detalhe?id=${pedido.id}`}>Pedido {pedido.numero}</Link>;
}

export function ListaPedidos() {
  const parametros = useSearchParams();
  const router = useRouter();
  const consulta = lerConsulta(parametros);
  const [numero, setNumero] = useState(consulta.numero ? String(consulta.numero) : '');
  const [de, setDe] = useState(consulta.de ?? '');
  const [ate, setAte] = useState(consulta.ate ?? '');
  const [dados, setDados] = useState<ListaPedidosPainelResposta | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  // Pedidos com dinheiro a devolver (etapa 5, fatia 5b): só para a faixa; falha não quebra a lista.
  const [totalADevolver, setTotalADevolver] = useState<number | null>(null);
  // Contestações abertas (etapa 5, fatia 6b): só para a faixa; falha não quebra a lista.
  const [totalContestados, setTotalContestados] = useState<number | null>(null);

  useEffect(() => {
    const controle = new AbortController();
    api
      .requisitar('/painel/pedidos', listaPedidosPainelRespostaSchema, {
        consulta: { aDevolver: true, porPagina: 1 },
        sinal: controle.signal,
      })
      .then((resposta) => setTotalADevolver(resposta.total))
      .catch(() => undefined);
    api
      .requisitar('/painel/pedidos', listaPedidosPainelRespostaSchema, {
        consulta: { contestacaoAberta: true, porPagina: 1 },
        sinal: controle.signal,
      })
      .then((resposta) => setTotalContestados(resposta.total))
      .catch(() => undefined);
    return () => controle.abort();
  }, []);

  const chave = `${consulta.status ?? ''}|${consulta.numero ?? ''}|${consulta.de ?? ''}|${consulta.ate ?? ''}|${consulta.aDevolver ?? ''}|${consulta.problemaPagamento ?? ''}|${consulta.aEnviar ?? ''}|${consulta.pagina}`;
  useEffect(() => {
    const controle = new AbortController();
    setErro(null);
    api
      .requisitar('/painel/pedidos', listaPedidosPainelRespostaSchema, {
        consulta: { ...consulta, porPagina: POR_PAGINA },
        sinal: controle.signal,
      })
      .then(setDados)
      .catch((falha: unknown) => {
        if (!controle.signal.aborted) setErro(mensagemDeErro(falha));
      });
    return () => controle.abort();
    // A chave resume a consulta.
  }, [chave]);

  function navegar(mudancas: Filtros) {
    const novos = new URLSearchParams(parametros.toString());
    for (const [nome, valor] of Object.entries(mudancas)) {
      if (valor === undefined || valor === '' || valor === 1) novos.delete(nome);
      else novos.set(nome, String(valor));
    }
    const texto = novos.toString();
    router.replace(texto ? `/pedidos?${texto}` : '/pedidos');
  }

  function filtrar(evento: FormEvent) {
    evento.preventDefault();
    navegar({ numero: numero.trim(), de, ate, pagina: 1 });
  }

  function limpar() {
    setNumero('');
    setDe('');
    setAte('');
    router.replace('/pedidos');
  }

  const filtrando = Boolean(
    consulta.status ||
    consulta.numero ||
    consulta.de ||
    consulta.ate ||
    consulta.aDevolver ||
    consulta.problemaPagamento ||
    consulta.aEnviar,
  );
  const periodoInvertido = Boolean(de && ate && de > ate);

  return (
    <>
      <div className="cabecalho-pagina">
        <h1>Pedidos</h1>
      </div>

      {totalADevolver && !consulta.aDevolver ? (
        <Aviso tipo="alerta">
          <p>
            {totalADevolver === 1
              ? '1 pedido com dinheiro a devolver ao comprador.'
              : `${formatarNumero(totalADevolver)} pedidos com dinheiro a devolver ao comprador.`}
          </p>
          <Botao onClick={() => navegar({ aDevolver: 'true', pagina: 1 })}>Ver esses pedidos</Botao>
        </Aviso>
      ) : null}

      {totalContestados && !consulta.problemaPagamento ? (
        <Aviso tipo="alerta">
          <p>{textoFaixaContestacoes(totalContestados, formatarNumero)}</p>
          <Botao onClick={() => navegar({ problemaPagamento: 'true', pagina: 1 })}>
            Ver pedidos com problema no pagamento
          </Botao>
        </Aviso>
      ) : null}

      <form
        role="search"
        className="linha"
        onSubmit={filtrar}
        style={{ marginBottom: 'var(--espaco-4)' }}
      >
        <Campo id="filtro-status" rotulo="Status">
          {(atributos) => (
            <select
              {...atributos}
              value={consulta.status ?? ''}
              onChange={(e) => navegar({ status: e.target.value, pagina: 1 })}
            >
              <option value="">Todos</option>
              {statusPedidoSchema.options.map((status) => (
                <option key={status} value={status}>
                  {ROTULO_STATUS_PEDIDO[status]}
                </option>
              ))}
            </select>
          )}
        </Campo>
        <Campo id="filtro-numero" rotulo="Número">
          {(atributos) => (
            <input
              {...atributos}
              type="number"
              inputMode="numeric"
              min={1}
              step={1}
              value={numero}
              onChange={(e) => setNumero(e.target.value)}
            />
          )}
        </Campo>
        <Campo id="filtro-de" rotulo="De">
          {(atributos) => (
            <input {...atributos} type="date" value={de} onChange={(e) => setDe(e.target.value)} />
          )}
        </Campo>
        <Campo
          id="filtro-ate"
          rotulo="Até"
          erro={
            periodoInvertido ? 'A data final deve ser igual ou posterior à inicial.' : undefined
          }
        >
          {(atributos) => (
            <input
              {...atributos}
              type="date"
              value={ate}
              min={de || undefined}
              onChange={(e) => setAte(e.target.value)}
            />
          )}
        </Campo>
        <label className="caixa">
          <input
            type="checkbox"
            checked={consulta.aEnviar === true}
            onChange={(e) => navegar({ aEnviar: e.target.checked ? 'true' : undefined, pagina: 1 })}
          />
          Só a enviar
        </label>
        <label className="caixa">
          <input
            type="checkbox"
            checked={consulta.aDevolver === true}
            onChange={(e) =>
              navegar({ aDevolver: e.target.checked ? 'true' : undefined, pagina: 1 })
            }
          />
          Só com dinheiro a devolver
        </label>
        <label className="caixa">
          <input
            type="checkbox"
            checked={consulta.problemaPagamento === true}
            onChange={(e) =>
              navegar({ problemaPagamento: e.target.checked ? 'true' : undefined, pagina: 1 })
            }
          />
          Só com problema no pagamento
        </label>
        <Botao type="submit" disabled={periodoInvertido}>
          Filtrar
        </Botao>
        {filtrando ? (
          <Botao type="button" variante="discreto" onClick={limpar}>
            Limpar filtros
          </Botao>
        ) : null}
      </form>

      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      {!dados && !erro ? <Carregando /> : null}
      {dados ? (
        <>
          <ListaCartoes
            itens={dados.itens}
            chave={(p) => p.id}
            legenda="Pedidos"
            vazio={textoVazio(consulta)}
            cartao={(p) => (
              <div className="pilha" style={{ gap: 'var(--espaco-1)', minWidth: 0 }}>
                <span className="linha" style={{ justifyContent: 'space-between' }}>
                  <strong>
                    <LinkPedido pedido={p} />
                  </strong>
                  <SeloStatus pedido={p} />
                </span>
                <span>{p.clienteNome}</span>
                <span>
                  {formatarReais(p.totalCentavos)} · {formatarNumero(p.quantidadeItens)}
                  {p.quantidadeItens === 1 ? ' item' : ' itens'}
                </span>
                <span>{formatarDataHora(p.criadoEm)}</span>
              </div>
            )}
            colunas={[
              { titulo: 'Pedido', celula: (p) => <LinkPedido pedido={p} /> },
              { titulo: 'Data', celula: (p) => formatarDataHora(p.criadoEm) },
              { titulo: 'Cliente', celula: (p) => p.clienteNome },
              { titulo: 'Itens', celula: (p) => formatarNumero(p.quantidadeItens) },
              { titulo: 'Total', celula: (p) => formatarReais(p.totalCentavos) },
              { titulo: 'Status', celula: (p) => <SeloStatus pedido={p} /> },
            ]}
          />
          {dados.total > 0 ? (
            <Paginacao
              pagina={dados.pagina}
              porPagina={dados.porPagina}
              total={dados.total}
              aoMudar={(pagina) => navegar({ pagina })}
            />
          ) : null}
        </>
      ) : null}
    </>
  );
}
