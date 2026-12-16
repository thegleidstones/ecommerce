'use client';

import {
  type ListaProdutosResposta,
  listaProdutosRespostaSchema,
  type ProdutoResumo,
  statusProdutoSchema,
} from '@ecommerce/contratos';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { type FormEvent, useEffect, useState } from 'react';
import { Aviso, Carregando } from '../../../componentes/aviso';
import { Botao, classesBotao } from '../../../componentes/botao';
import { Campo } from '../../../componentes/campo';
import { ListaCartoes } from '../../../componentes/lista-cartoes';
import { Paginacao } from '../../../componentes/paginacao';
import { api, mensagemDeErro } from '../../../lib/api';
import { formatarNumero, formatarReais } from '../../../lib/formatos';
import { useSessao } from '../../../lib/sessao';
import { listarComE, ROTULO_PENDENCIA_FISCAL, ROTULO_STATUS_PRODUTO } from '../../../lib/textos';

const POR_PAGINA = 20;

function lerConsulta(parametros: URLSearchParams) {
  const status = statusProdutoSchema.safeParse(parametros.get('status'));
  const pagina = Number(parametros.get('pagina'));
  return {
    q: parametros.get('q')?.trim() ?? '',
    status: status.success ? status.data : undefined,
    pagina: Number.isInteger(pagina) && pagina > 0 ? pagina : 1,
  };
}

function Preco({ produto }: { produto: ProdutoResumo }) {
  if (produto.precoAPartirDeCentavos === null) return <span>Sem preço</span>;
  return <span>a partir de {formatarReais(produto.precoAPartirDeCentavos)}</span>;
}

function PendenciasFiscais({ produto }: { produto: ProdutoResumo }) {
  if (produto.pendenciasFiscais.length === 0)
    return <span className="etiqueta etiqueta-sucesso">Completo</span>;
  const faltam = listarComE(produto.pendenciasFiscais.map((p) => ROTULO_PENDENCIA_FISCAL[p]));
  return (
    <span className="etiqueta etiqueta-alerta" title={`Falta: ${faltam}`}>
      Fiscal: falta {faltam}
    </span>
  );
}

function Miniatura({ produto }: { produto: ProdutoResumo }) {
  if (!produto.miniaturaUrl) return <span className="miniatura" aria-hidden="true" />;
  return (
    // Export estático sem otimizador de imagens: <img> direto com a menor versão.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      className="miniatura"
      src={produto.miniaturaUrl}
      alt=""
      width={48}
      height={48}
      loading="lazy"
      decoding="async"
    />
  );
}

export function ListaProdutos() {
  const parametros = useSearchParams();
  const router = useRouter();
  const { pode } = useSessao();
  const consulta = lerConsulta(parametros);
  const [busca, setBusca] = useState(consulta.q);
  const [dados, setDados] = useState<ListaProdutosResposta | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  const chave = `${consulta.q}|${consulta.status ?? ''}|${consulta.pagina}`;
  useEffect(() => {
    const controle = new AbortController();
    setErro(null);
    api
      .requisitar('/painel/produtos', listaProdutosRespostaSchema, {
        consulta: {
          q: consulta.q || undefined,
          status: consulta.status,
          pagina: consulta.pagina,
          porPagina: POR_PAGINA,
        },
        sinal: controle.signal,
      })
      .then(setDados)
      .catch((falha: unknown) => {
        if (!controle.signal.aborted) setErro(mensagemDeErro(falha));
      });
    return () => controle.abort();
    // A chave resume a consulta.
  }, [chave]);

  function navegar(mudancas: Partial<{ q: string; status: string; pagina: number }>) {
    const novos = new URLSearchParams(parametros.toString());
    for (const [nome, valor] of Object.entries(mudancas)) {
      if (valor === undefined || valor === '' || valor === 1) novos.delete(nome);
      else novos.set(nome, String(valor));
    }
    const texto = novos.toString();
    router.replace(texto ? `/produtos?${texto}` : '/produtos');
  }

  function buscar(evento: FormEvent) {
    evento.preventDefault();
    navegar({ q: busca.trim(), pagina: 1 });
  }

  return (
    <>
      <div className="cabecalho-pagina">
        <h1>Produtos</h1>
        {pode('catalogo.editar') ? (
          <Link href="/produtos/novo" className={classesBotao('primario')}>
            Novo produto
          </Link>
        ) : null}
      </div>

      <form
        role="search"
        className="linha"
        onSubmit={buscar}
        style={{ marginBottom: 'var(--espaco-4)' }}
      >
        <Campo id="busca" rotulo="Buscar por nome, marca ou SKU" className="largura-total">
          {(atributos) => (
            <input
              {...atributos}
              type="search"
              value={busca}
              maxLength={100}
              onChange={(e) => setBusca(e.target.value)}
            />
          )}
        </Campo>
        <Campo id="filtro-status" rotulo="Status">
          {(atributos) => (
            <select
              {...atributos}
              value={consulta.status ?? ''}
              onChange={(e) => navegar({ status: e.target.value, pagina: 1 })}
            >
              <option value="">Todos</option>
              {statusProdutoSchema.options.map((status) => (
                <option key={status} value={status}>
                  {ROTULO_STATUS_PRODUTO[status]}
                </option>
              ))}
            </select>
          )}
        </Campo>
        <Botao type="submit">Buscar</Botao>
      </form>

      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      {!dados && !erro ? <Carregando /> : null}
      {dados ? (
        <>
          <ListaCartoes
            itens={dados.itens}
            chave={(p) => p.id}
            legenda="Produtos"
            vazio={
              consulta.q || consulta.status
                ? 'Nenhum produto encontrado.'
                : 'Nenhum produto cadastrado ainda.'
            }
            cartao={(p) => (
              <div className="produto-cartao">
                <Miniatura produto={p} />
                <div className="pilha" style={{ gap: 'var(--espaco-1)', minWidth: 0 }}>
                  <Link href={`/produtos/editar?id=${p.id}`}>
                    <strong>{p.nome}</strong>
                  </Link>
                  <span>
                    {ROTULO_STATUS_PRODUTO[p.status]} · <Preco produto={p} />
                  </span>
                  <span>
                    {formatarNumero(p.totalVariacoes)}
                    {p.totalVariacoes === 1 ? ' variação' : ' variações'} · estoque{' '}
                    {formatarNumero(p.estoqueDisponivel)}
                  </span>
                  <PendenciasFiscais produto={p} />
                </div>
              </div>
            )}
            colunas={[
              { titulo: 'Imagem', celula: (p) => <Miniatura produto={p} /> },
              {
                titulo: 'Produto',
                celula: (p) => <Link href={`/produtos/editar?id=${p.id}`}>{p.nome}</Link>,
              },
              { titulo: 'Status', celula: (p) => ROTULO_STATUS_PRODUTO[p.status] },
              { titulo: 'Preço', celula: (p) => <Preco produto={p} /> },
              { titulo: 'Variações', celula: (p) => formatarNumero(p.totalVariacoes) },
              { titulo: 'Estoque', celula: (p) => formatarNumero(p.estoqueDisponivel) },
              { titulo: 'Fiscal', celula: (p) => <PendenciasFiscais produto={p} /> },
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
