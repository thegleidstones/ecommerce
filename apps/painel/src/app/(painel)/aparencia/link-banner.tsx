'use client';

import {
  type CategoriaResposta,
  type LinkInternoTema,
  listaProdutosRespostaSchema,
  type ProdutoResumo,
} from '@ecommerce/contratos';
import { useEffect, useState } from 'react';
import { Campo } from '../../../componentes/campo';
import { type ClienteApi, mensagemDeErro } from '../../../lib/api';
import { categoriasEmArvore } from '../../../lib/categorias';
import { ROTULO_STATUS_PRODUTO } from '../../../lib/textos';

type TipoLink = LinkInternoTema['tipo'] | '';

/** Atraso da busca de produtos enquanto a pessoa digita. */
const ATRASO_BUSCA_MS = 300;

function BuscaProduto({
  api,
  id,
  slug,
  aoEscolher,
}: {
  api: ClienteApi;
  id: string;
  slug: string;
  aoEscolher: (produto: ProdutoResumo) => void;
}) {
  const [termo, setTermo] = useState('');
  const [resultado, setResultado] = useState<{
    termo: string;
    itens: ProdutoResumo[];
    erro?: string;
  } | null>(null);
  const busca = termo.trim();

  useEffect(() => {
    if (busca.length < 2) return;
    const controle = new AbortController();
    const espera = setTimeout(() => {
      api
        .requisitar('/painel/produtos', listaProdutosRespostaSchema, {
          consulta: { q: busca, porPagina: 10 },
          sinal: controle.signal,
        })
        .then((lista) => setResultado({ termo: busca, itens: lista.itens }))
        .catch((falha: unknown) => {
          if (controle.signal.aborted) return;
          setResultado({ termo: busca, itens: [], erro: mensagemDeErro(falha) });
        });
    }, ATRASO_BUSCA_MS);
    return () => {
      clearTimeout(espera);
      controle.abort();
    };
  }, [api, busca]);

  const atual = resultado && resultado.termo === busca ? resultado : null;
  return (
    <div className="pilha" style={{ gap: 'var(--espaco-2)' }}>
      <p className="dica" style={{ margin: 0 }}>
        {slug ? (
          <>
            Produto escolhido: <code>{slug}</code>
          </>
        ) : (
          'Nenhum produto escolhido.'
        )}
      </p>
      <Campo id={id} rotulo="Buscar produto pelo nome">
        {(a) => (
          <input
            {...a}
            type="search"
            autoComplete="off"
            value={termo}
            onChange={(e) => setTermo(e.target.value)}
          />
        )}
      </Campo>
      {busca.length >= 2 && !atual ? <p role="status">Buscando…</p> : null}
      {atual?.erro ? <p className="campo-erro">{atual.erro}</p> : null}
      {atual && !atual.erro ? (
        atual.itens.length === 0 ? (
          <p role="status">Nenhum produto encontrado.</p>
        ) : (
          <ul className="resultados-busca" aria-label="Produtos encontrados">
            {atual.itens.map((produto) => (
              <li key={produto.id}>
                <button
                  type="button"
                  className="botao botao-discreto"
                  aria-pressed={produto.slug === slug}
                  onClick={() => {
                    aoEscolher(produto);
                    setTermo('');
                  }}
                >
                  {produto.nome}
                  {produto.status !== 'ativo' ? (
                    <span className="etiqueta">{ROTULO_STATUS_PRODUTO[produto.status]}</span>
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </div>
  );
}

/**
 * Link de um banner: página inicial, uma categoria (da árvore) ou um produto (busca por nome).
 * Guarda só o slug: nunca URL livre.
 */
export function LinkBanner({
  api,
  id,
  valor,
  aoMudar,
  categorias,
  erro,
}: {
  api: ClienteApi;
  id: string;
  valor: LinkInternoTema | null;
  aoMudar: (link: LinkInternoTema | null) => void;
  categorias: readonly CategoriaResposta[];
  erro: string | undefined;
}) {
  const tipo: TipoLink = valor?.tipo ?? '';
  const arvore = categoriasEmArvore(categorias);

  function mudarTipo(novo: TipoLink) {
    if (novo === '') aoMudar(null);
    else if (novo === 'inicio') aoMudar({ tipo: 'inicio' });
    else if (novo === 'categoria')
      aoMudar({ tipo: 'categoria', slug: arvore[0]?.categoria.slug ?? '' });
    else aoMudar({ tipo: 'produto', slug: '' });
  }

  return (
    <div className="pilha" style={{ gap: 'var(--espaco-2)' }}>
      <Campo id={`${id}-tipo`} rotulo="Link do banner" erro={erro}>
        {(a) => (
          <select {...a} value={tipo} onChange={(e) => mudarTipo(e.target.value as TipoLink)}>
            <option value="">Sem link</option>
            <option value="inicio">Página inicial</option>
            <option value="categoria">Uma categoria</option>
            <option value="produto">Um produto</option>
          </select>
        )}
      </Campo>
      {valor?.tipo === 'categoria' ? (
        <Campo id={`${id}-categoria`} rotulo="Categoria">
          {(a) => (
            <select
              {...a}
              value={valor.slug}
              onChange={(e) => aoMudar({ tipo: 'categoria', slug: e.target.value })}
            >
              {arvore.length === 0 ? <option value="">Nenhuma categoria cadastrada</option> : null}
              {arvore.map(({ categoria, nivel }) => (
                <option key={categoria.id} value={categoria.slug}>
                  {`${'— '.repeat(nivel)}${categoria.nome}`}
                </option>
              ))}
            </select>
          )}
        </Campo>
      ) : null}
      {valor?.tipo === 'produto' ? (
        <BuscaProduto
          api={api}
          id={`${id}-produto`}
          slug={valor.slug}
          aoEscolher={(produto) => aoMudar({ tipo: 'produto', slug: produto.slug })}
        />
      ) : null}
    </div>
  );
}
