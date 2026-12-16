'use client';

import {
  type CategoriaResposta,
  listaCategoriasRespostaSchema,
  listaOpcoesRespostaSchema,
  type OpcaoResposta,
  type ProdutoPainelResposta,
  produtoPainelRespostaSchema,
} from '@ecommerce/contratos';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Aviso, Carregando } from '../../../../componentes/aviso';
import { api, mensagemDeErro } from '../../../../lib/api';
import { useSessao } from '../../../../lib/sessao';
import { ROTULO_STATUS_PRODUTO } from '../../../../lib/textos';
import { SecaoBasico } from './secao-basico';
import { SecaoImagens } from './secao-imagens';
import { SecaoMatriz } from './secao-matriz';
import { SecaoMedidas } from './secao-medidas';
import { SecaoVariacoes } from './secao-variacoes';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SECOES = [
  ['secao-basico', 'Dados'],
  ['secao-matriz', 'Opções'],
  ['secao-variacoes', 'Variações'],
  ['secao-medidas', 'Peso e dimensões'],
  ['secao-imagens', 'Imagens'],
] as const;

export function EditarProduto() {
  const id = useSearchParams().get('id') ?? '';
  const { pode } = useSessao();
  const [produto, setProduto] = useState<ProdutoPainelResposta | null>(null);
  const [categorias, setCategorias] = useState<CategoriaResposta[]>([]);
  const [opcoes, setOpcoes] = useState<OpcaoResposta[]>([]);
  const [erro, setErro] = useState<string | null>(null);
  /** Muda quando as variações mudam por outra seção: as grades remontam com os dados novos. */
  const [versaoVariacoes, setVersaoVariacoes] = useState(0);

  const recarregar = useCallback(async () => {
    const atual = await api.requisitar(`/painel/produtos/${id}`, produtoPainelRespostaSchema);
    setProduto(atual);
    return atual;
  }, [id]);

  useEffect(() => {
    if (!UUID.test(id)) return;
    setErro(null);
    Promise.all([
      recarregar(),
      api.requisitar('/painel/categorias', listaCategoriasRespostaSchema),
      api.requisitar('/painel/opcoes', listaOpcoesRespostaSchema),
    ])
      .then(([, listaCategorias, listaOpcoes]) => {
        setCategorias(listaCategorias.itens);
        setOpcoes(listaOpcoes.itens);
      })
      .catch((falha: unknown) => setErro(mensagemDeErro(falha)));
  }, [id, recarregar]);

  const variacoesMudaram = useCallback((atual: ProdutoPainelResposta) => {
    setProduto(atual);
    setVersaoVariacoes((v) => v + 1);
  }, []);

  if (!UUID.test(id)) {
    return (
      <Aviso tipo="erro">
        Produto não informado. <Link href="/produtos">Voltar para os produtos</Link>.
      </Aviso>
    );
  }
  if (erro && !produto) return <Aviso tipo="erro">{erro}</Aviso>;
  if (!produto) return <Carregando />;

  const podeEditar = pode('catalogo.editar');
  const props = { produto, podeEditar };
  return (
    <>
      <div className="cabecalho-pagina">
        <h1>{produto.nome}</h1>
        <span className="etiqueta">{ROTULO_STATUS_PRODUTO[produto.status]}</span>
      </div>
      <p>
        <Link href="/produtos">Voltar para os produtos</Link> ·{' '}
        <Link href={`/estoque?produtoId=${produto.id}`}>Estoque e histórico</Link>
      </p>
      {!podeEditar ? <Aviso>Seu papel nesta loja permite só consultar o catálogo.</Aviso> : null}
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      <nav
        aria-label="Seções do produto"
        className="linha"
        style={{ marginBottom: 'var(--espaco-4)' }}
      >
        {SECOES.map(([ancora, rotulo]) => (
          <a key={ancora} href={`#${ancora}`} className="botao botao-discreto">
            {rotulo}
          </a>
        ))}
      </nav>
      <SecaoBasico {...props} categorias={categorias} aoSalvar={setProduto} />
      <SecaoMatriz
        key={`matriz-${versaoVariacoes}`}
        {...props}
        opcoes={opcoes}
        aoGerar={variacoesMudaram}
      />
      <SecaoVariacoes
        key={`variacoes-${versaoVariacoes}`}
        {...props}
        podeAjustarEstoque={pode('estoque.ajustar')}
        aoSalvar={async () => variacoesMudaram(await recarregar())}
      />
      <SecaoMedidas
        key={`medidas-${versaoVariacoes}`}
        {...props}
        aoSalvar={async () => variacoesMudaram(await recarregar())}
      />
      <SecaoImagens {...props} recarregar={recarregar} />
    </>
  );
}
