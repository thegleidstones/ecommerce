'use client';

import {
  acaoEventosRespostaSchema,
  type EventoProblema,
  type ListaEventosProblemaResposta,
  listaEventosProblemaRespostaSchema,
} from '@ecommerce/contratos';
import { Aviso, Carregando, formatarDataHora, ListaCartoes, Paginacao } from '@ecommerce/ui/painel';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Confirmacao } from '../../../componentes/confirmacao';
import { api, mensagemDeErro } from '../../../lib/api';
import {
  type AcaoEventos,
  contarEventos,
  nomeDoEvento,
  paginaValida,
  podeSelecionar,
  type ResumoAcao,
  resumoDaAcao,
  textoDoMotivo,
} from '../../../lib/eventos';
import { useSessao } from '../../../lib/sessao';

export function ListaProblemas() {
  const { pode } = useSessao();
  const [consulta, setConsulta] = useState({ pagina: 1 });
  const [dados, setDados] = useState<ListaEventosProblemaResposta | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [marcados, setMarcados] = useState<ReadonlySet<string>>(new Set());
  const [ocupado, setOcupado] = useState<AcaoEventos | null>(null);
  const [resultado, setResultado] = useState<ResumoAcao | null>(null);
  const caixaResultado = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controle = new AbortController();
    setErro(null);
    api
      .requisitar('/master/eventos-problema', listaEventosProblemaRespostaSchema, {
        consulta,
        sinal: controle.signal,
      })
      .then((resposta) => {
        if (controle.signal.aborted) return;
        // A ação esvaziou a última página: volta para a que passou a ser a última.
        const pagina = paginaValida(resposta);
        if (pagina === resposta.pagina) setDados(resposta);
        else setConsulta({ pagina });
      })
      .catch((falha: unknown) => {
        if (controle.signal.aborted) return;
        setDados(null);
        setErro(mensagemDeErro(falha));
      });
    return () => controle.abort();
  }, [consulta]);

  // O botão clicado some com a confirmação: sem levar o foco, quem usa o teclado se perde.
  useEffect(() => {
    if (resultado) caixaResultado.current?.focus();
  }, [resultado]);

  const descarta = pode('eventos.descartar');
  const selecionaveis = (dados?.itens ?? []).filter((evento) => podeSelecionar(evento, descarta));
  // Só o que está na tela: um evento que saiu da lista não pode continuar contando.
  const ids = selecionaveis.filter(({ id }) => marcados.has(id)).map(({ id }) => id);

  function alternar(id: string, marcar: boolean) {
    const novos = new Set(marcados);
    if (marcar) novos.add(id);
    else novos.delete(id);
    setMarcados(novos);
  }

  function irPara(pagina: number) {
    setMarcados(new Set());
    setConsulta({ pagina });
  }

  /**
   * Com erro também fecha a confirmação e recarrega, porque a ação pode ter valido para uma parte. A
   * seleção fica, para tentar de novo com o que ainda estiver na lista.
   */
  async function agir(acao: AcaoEventos): Promise<boolean> {
    setOcupado(acao);
    setResultado(null);
    try {
      const resposta = await api.requisitar(
        `/master/eventos-problema/${acao}`,
        acaoEventosRespostaSchema,
        { metodo: 'POST', corpo: { ids } },
      );
      setResultado(resumoDaAcao(acao, resposta));
      setMarcados(new Set());
    } catch (falha) {
      setResultado({ tipo: 'erro', texto: mensagemDeErro(falha) });
    } finally {
      setOcupado(null);
      setConsulta({ ...consulta });
    }
    return true;
  }

  const caixa = (evento: EventoProblema) => (
    <label className="caixa">
      <input
        type="checkbox"
        aria-label={`Selecionar ${nomeDoEvento(evento.tipo)}, ${evento.loja?.nome ?? 'sem loja'}, ${formatarDataHora(evento.falhouEm)}`}
        checked={ids.includes(evento.id)}
        disabled={ocupado !== null || !podeSelecionar(evento, descarta)}
        onChange={(e) => alternar(evento.id, e.target.checked)}
      />
    </label>
  );

  return (
    <>
      <div className="cabecalho-pagina">
        <h1>Problemas</h1>
      </div>
      <p>
        Eventos que falharam em todas as tentativas, como cobranças, estornos, etiquetas e e-mails.
        Resolva a causa e reenvie. Cada um sai da lista cerca de 30 dias depois da falha.
      </p>

      {resultado ? (
        <div ref={caixaResultado} tabIndex={-1}>
          <Aviso tipo={resultado.tipo}>{resultado.texto}</Aviso>
        </div>
      ) : null}
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      {!dados && !erro ? <Carregando /> : null}

      {dados && dados.itens.length > 0 ? (
        <section className="secao pilha" aria-label="Ações sobre os eventos selecionados">
          <label className="caixa">
            <input
              type="checkbox"
              checked={ids.length > 0 && ids.length === selecionaveis.length}
              disabled={ocupado !== null || selecionaveis.length === 0}
              onChange={(e) =>
                setMarcados(new Set(e.target.checked ? selecionaveis.map(({ id }) => id) : []))
              }
            />
            Selecionar todos desta página
          </label>
          <p aria-live="polite">
            {ids.length === 0
              ? 'Nenhum evento selecionado.'
              : `${contarEventos(ids.length)} ${ids.length === 1 ? 'selecionado' : 'selecionados'}.`}
          </p>
          {/* `key`: desmarcar tudo fecha a confirmação, que não teria mais sobre o que agir. */}
          <Confirmacao
            key={`reenviar-${ids.length > 0}`}
            descricao="Reenviar: o evento volta à fila, com novas tentativas. Uma cobrança que o provedor recusou não é refeita: o pedido expira."
            rotulo="Reenviar"
            pergunta={`Reenviar ${contarEventos(ids.length)}? Se a causa não foi resolvida, a falha se repete.`}
            rotuloConfirmar="Confirmar reenvio"
            ocupado={ocupado === 'reenviar'}
            desabilitado={ocupado !== null || ids.length === 0}
            aoConfirmar={() => agir('reenviar')}
          />
          {descarta ? (
            <Confirmacao
              key={`descartar-${ids.length > 0}`}
              descricao="Descartar: para o que não tem solução."
              rotulo="Descartar"
              pergunta={`Descartar ${contarEventos(ids.length)}? O que foi descartado não será processado, e não dá para desfazer.`}
              rotuloConfirmar="Confirmar descarte"
              variante="perigo"
              ocupado={ocupado === 'descartar'}
              desabilitado={ocupado !== null || ids.length === 0}
              aoConfirmar={() => agir('descartar')}
            />
          ) : null}
        </section>
      ) : null}

      {dados ? (
        <>
          <ListaCartoes
            itens={dados.itens}
            chave={(evento) => evento.id}
            legenda="Eventos com problema"
            vazio="Nenhum evento com problema."
            colunas={[
              { titulo: 'Selecionar', celula: caixa },
              { titulo: 'Evento', celula: (evento) => nomeDoEvento(evento.tipo) },
              {
                titulo: 'Loja',
                celula: ({ loja }) =>
                  loja ? (
                    <Link href={`/lojas/detalhe?id=${loja.id}`}>{loja.nome}</Link>
                  ) : (
                    'Sem loja'
                  ),
              },
              {
                titulo: 'Motivo',
                celula: (evento) => (
                  <span style={{ overflowWrap: 'anywhere' }}>{textoDoMotivo(evento.motivo)}</span>
                ),
              },
              { titulo: 'Tentativas', celula: (evento) => evento.tentativas },
              { titulo: 'Falhou em', celula: (evento) => formatarDataHora(evento.falhouEm) },
            ]}
          />
          {dados.total > 0 ? (
            <Paginacao
              pagina={dados.pagina}
              porPagina={dados.porPagina}
              total={dados.total}
              aoMudar={irPara}
            />
          ) : null}
        </>
      ) : null}
    </>
  );
}
