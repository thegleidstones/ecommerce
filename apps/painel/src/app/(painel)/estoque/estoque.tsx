'use client';

import {
  type AjustarEstoqueEntrada,
  ajustarEstoqueEntradaSchema,
  type ListaMovimentacoesResposta,
  listaMovimentacoesRespostaSchema,
  type ListaProdutosResposta,
  listaProdutosRespostaSchema,
  listaSaldosRespostaSchema,
  movimentacaoRespostaSchema,
  type ProdutoPainelResposta,
  produtoPainelRespostaSchema,
  type SaldoResposta,
} from '@ecommerce/contratos';
import { zodResolver } from '@hookform/resolvers/zod';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Aviso, Carregando } from '../../../componentes/aviso';
import { Botao } from '../../../componentes/botao';
import { Campo } from '../../../componentes/campo';
import { ListaCartoes } from '../../../componentes/lista-cartoes';
import { Paginacao } from '../../../componentes/paginacao';
import { api, ErroApi, mensagemDeErro } from '../../../lib/api';
import {
  formatarDataHora,
  formatarNumero,
  inteiroOuNulo,
  textoOuIndefinido,
} from '../../../lib/formatos';
import { useSessao } from '../../../lib/sessao';
import {
  nomeDaVariacao,
  ROTULO_ORIGEM_MOVIMENTACAO,
  ROTULO_TIPO_MOVIMENTACAO,
} from '../../../lib/textos';
import '../../../lib/validacao';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const respostaAjusteSchema = z.object({ movimentacao: movimentacaoRespostaSchema.nullable() });

/** Sem produto escolhido: busca para chegar ao estoque de um produto. */
function EscolherProduto() {
  const [busca, setBusca] = useState('');
  const [dados, setDados] = useState<ListaProdutosResposta | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  async function buscar(evento?: FormEvent) {
    evento?.preventDefault();
    setErro(null);
    try {
      setDados(
        await api.requisitar('/painel/produtos', listaProdutosRespostaSchema, {
          consulta: { q: busca.trim() || undefined, porPagina: 20 },
        }),
      );
    } catch (falha) {
      setErro(mensagemDeErro(falha));
    }
  }

  useEffect(() => {
    void buscar();
    // Primeira carga: produtos mais recentes.
  }, []);

  return (
    <>
      <p>Escolha o produto para ver e ajustar o estoque das variações.</p>
      <form
        role="search"
        className="linha"
        onSubmit={(evento) => void buscar(evento)}
        style={{ marginBottom: 'var(--espaco-4)' }}
      >
        <Campo id="busca-estoque" rotulo="Buscar produto ou SKU" className="largura-total">
          {(a) => (
            <input
              {...a}
              type="search"
              value={busca}
              maxLength={100}
              onChange={(e) => setBusca(e.target.value)}
            />
          )}
        </Campo>
        <Botao type="submit">Buscar</Botao>
      </form>
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      {dados ? (
        <ListaCartoes
          itens={dados.itens}
          chave={(p) => p.id}
          legenda="Produtos"
          vazio="Nenhum produto encontrado."
          colunas={[
            {
              titulo: 'Produto',
              celula: (p) => <Link href={`/estoque?produtoId=${p.id}`}>{p.nome}</Link>,
            },
            { titulo: 'Variações', celula: (p) => formatarNumero(p.totalVariacoes) },
            { titulo: 'Estoque disponível', celula: (p) => formatarNumero(p.estoqueDisponivel) },
          ]}
        />
      ) : (
        <Carregando />
      )}
    </>
  );
}

function AjusteSaldo({
  saldo,
  nome,
  aoAjustar,
}: {
  saldo: SaldoResposta;
  nome: string;
  aoAjustar: (mensagem: string, conflito: boolean) => Promise<void>;
}) {
  const formulario = useForm<
    z.input<typeof ajustarEstoqueEntradaSchema>,
    unknown,
    AjustarEstoqueEntrada
  >({
    resolver: zodResolver(ajustarEstoqueEntradaSchema),
    defaultValues: { disponivel: saldo.disponivel, disponivelEsperado: saldo.disponivel },
  });
  const { errors, isSubmitting } = formulario.formState;
  const [erro, setErro] = useState<string | null>(null);

  async function ajustar(entrada: AjustarEstoqueEntrada) {
    setErro(null);
    try {
      const { movimentacao } = await api.requisitar(
        `/painel/estoque/${saldo.variacaoId}`,
        respostaAjusteSchema,
        { metodo: 'PUT', corpo: { ...entrada, disponivelEsperado: saldo.disponivel } },
      );
      await aoAjustar(
        movimentacao
          ? `Saldo de ${nome} ajustado para ${formatarNumero(movimentacao.saldoApos)}.`
          : `O saldo de ${nome} já era esse.`,
        false,
      );
    } catch (falha) {
      if (falha instanceof ErroApi && falha.status === 409) {
        // Venda ou reserva no meio do caminho: recarrega e pede para conferir.
        await aoAjustar(`${falha.message} (${nome})`, true);
        return;
      }
      setErro(mensagemDeErro(falha));
    }
  }

  return (
    <form
      noValidate
      onSubmit={(evento) => void formulario.handleSubmit(ajustar)(evento)}
      className="pilha"
      style={{ gap: 'var(--espaco-2)' }}
    >
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      <div className="grade-campos">
        <Campo
          id={`novo-saldo-${saldo.variacaoId}`}
          rotulo="Saldo contado"
          dica="Quantidade que você tem agora; a diferença vira movimentação."
          erro={errors.disponivel?.message}
        >
          {(a) => (
            <input
              {...a}
              type="text"
              inputMode="numeric"
              {...formulario.register('disponivel', { setValueAs: inteiroOuNulo })}
            />
          )}
        </Campo>
        <Campo
          id={`motivo-${saldo.variacaoId}`}
          rotulo="Motivo (opcional)"
          erro={errors.motivo?.message}
        >
          {(a) => (
            <input
              {...a}
              type="text"
              maxLength={200}
              placeholder="Ex.: inventário, avaria"
              {...formulario.register('motivo', { setValueAs: textoOuIndefinido })}
            />
          )}
        </Campo>
      </div>
      <div>
        <Botao type="submit" ocupado={isSubmitting}>
          {isSubmitting ? 'Ajustando…' : 'Ajustar saldo'}
        </Botao>
      </div>
    </form>
  );
}

function Historico({
  variacaoId,
  nome,
  versao,
}: {
  variacaoId: string;
  nome: string;
  versao: number;
}) {
  const [pagina, setPagina] = useState(1);
  const [dados, setDados] = useState<ListaMovimentacoesResposta | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    const controle = new AbortController();
    setErro(null);
    api
      .requisitar(`/painel/estoque/${variacaoId}/movimentacoes`, listaMovimentacoesRespostaSchema, {
        consulta: { pagina, porPagina: 20 },
        sinal: controle.signal,
      })
      .then(setDados)
      .catch((falha: unknown) => {
        if (!controle.signal.aborted) setErro(mensagemDeErro(falha));
      });
    return () => controle.abort();
  }, [variacaoId, pagina, versao]);

  return (
    <section className="secao" aria-labelledby="titulo-historico">
      <h2 id="titulo-historico">Histórico de {nome}</h2>
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      {!dados && !erro ? <Carregando /> : null}
      {dados ? (
        <>
          <ListaCartoes
            itens={dados.itens}
            chave={(m) => m.id}
            legenda={`Movimentações de ${nome}`}
            vazio="Nenhuma movimentação."
            colunas={[
              { titulo: 'Data', celula: (m) => formatarDataHora(m.criadoEm) },
              { titulo: 'Tipo', celula: (m) => ROTULO_TIPO_MOVIMENTACAO[m.tipo] },
              {
                titulo: 'Quantidade',
                celula: (m) => (m.quantidade > 0 ? '+' : '') + formatarNumero(m.quantidade),
              },
              { titulo: 'Saldo após', celula: (m) => formatarNumero(m.saldoApos) },
              { titulo: 'Origem', celula: (m) => ROTULO_ORIGEM_MOVIMENTACAO[m.origem] },
              { titulo: 'Motivo', celula: (m) => m.motivo ?? '—' },
            ]}
          />
          {dados.total > 0 ? (
            <Paginacao
              pagina={dados.pagina}
              porPagina={dados.porPagina}
              total={dados.total}
              aoMudar={setPagina}
            />
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function EstoqueDoProduto({ produtoId }: { produtoId: string }) {
  const { pode } = useSessao();
  const [produto, setProduto] = useState<ProdutoPainelResposta | null>(null);
  const [saldos, setSaldos] = useState<SaldoResposta[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<{ texto: string; conflito: boolean } | null>(null);
  const [selecionada, setSelecionada] = useState<string | null>(null);
  const [versao, setVersao] = useState(0);

  const carregarSaldos = useCallback(async () => {
    const lista = await api.requisitar(
      `/painel/produtos/${produtoId}/estoque`,
      listaSaldosRespostaSchema,
    );
    setSaldos(lista.itens);
    setVersao((v) => v + 1);
  }, [produtoId]);

  useEffect(() => {
    setErro(null);
    Promise.all([
      api.requisitar(`/painel/produtos/${produtoId}`, produtoPainelRespostaSchema).then(setProduto),
      carregarSaldos(),
    ]).catch((falha: unknown) => setErro(mensagemDeErro(falha)));
  }, [produtoId, carregarSaldos]);

  if (erro) return <Aviso tipo="erro">{erro}</Aviso>;
  if (!produto || !saldos) return <Carregando />;

  const nomes = new Map(produto.variacoes.map((v) => [v.id, nomeDaVariacao(v.valores)]));
  const nomeSelecionada = selecionada ? (nomes.get(selecionada) ?? 'variação') : null;
  const podeAjustar = pode('estoque.ajustar');

  return (
    <>
      <p>
        <Link href={`/produtos/editar?id=${produto.id}`}>{produto.nome}</Link> ·{' '}
        <Link href="/estoque">Outro produto</Link>
      </p>
      {aviso ? <Aviso tipo={aviso.conflito ? 'alerta' : 'sucesso'}>{aviso.texto}</Aviso> : null}
      {!podeAjustar ? <p className="dica">Seu papel permite só consultar o estoque.</p> : null}
      <ul className="cartoes" aria-label="Saldos por variação">
        {saldos.map((saldo) => {
          const nome = nomes.get(saldo.variacaoId) ?? saldo.sku;
          return (
            <li key={saldo.variacaoId} className="cartao pilha" style={{ gap: 'var(--espaco-3)' }}>
              <div>
                <strong>{nome}</strong> <small>SKU {saldo.sku}</small>
                <dl>
                  <dt>Disponível</dt>
                  <dd>{formatarNumero(saldo.disponivel)}</dd>
                  <dt>Reservado</dt>
                  <dd>{formatarNumero(saldo.reservado)}</dd>
                </dl>
              </div>
              {podeAjustar ? (
                <AjusteSaldo
                  key={`${saldo.variacaoId}-${saldo.disponivel}-${versao}`}
                  saldo={saldo}
                  nome={nome}
                  aoAjustar={async (texto, conflito) => {
                    setAviso({ texto, conflito });
                    await carregarSaldos().catch((falha: unknown) =>
                      setErro(mensagemDeErro(falha)),
                    );
                  }}
                />
              ) : null}
              <div>
                <Botao
                  variante="discreto"
                  aria-pressed={selecionada === saldo.variacaoId}
                  onClick={() => setSelecionada(saldo.variacaoId)}
                >
                  Ver histórico
                </Botao>
              </div>
            </li>
          );
        })}
      </ul>
      {selecionada && nomeSelecionada ? (
        <div style={{ marginTop: 'var(--espaco-5)' }}>
          <Historico
            key={selecionada}
            variacaoId={selecionada}
            nome={nomeSelecionada}
            versao={versao}
          />
        </div>
      ) : null}
    </>
  );
}

export function Estoque() {
  const produtoId = useSearchParams().get('produtoId') ?? '';
  const router = useRouter();
  const valido = UUID.test(produtoId);
  useEffect(() => {
    if (produtoId && !valido) router.replace('/estoque');
  }, [produtoId, valido, router]);
  return (
    <>
      <div className="cabecalho-pagina">
        <h1>Estoque</h1>
      </div>
      {valido ? <EstoqueDoProduto key={produtoId} produtoId={produtoId} /> : <EscolherProduto />}
    </>
  );
}
