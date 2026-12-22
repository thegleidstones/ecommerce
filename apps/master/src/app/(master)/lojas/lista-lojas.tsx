'use client';

import {
  type ListaLojasResposta,
  listaLojasRespostaSchema,
  type LojaResumo,
} from '@ecommerce/contratos';
import {
  Aviso,
  Botao,
  Campo,
  Carregando,
  classesBotao,
  formatarDataHora,
  ListaCartoes,
  Paginacao,
} from '@ecommerce/ui/painel';
import Link from 'next/link';
import { type FormEvent, useEffect, useState } from 'react';
import { SeloStatus } from '../../../componentes/selo-status';
import { api, mensagemDeErro } from '../../../lib/api';
import { useSessao } from '../../../lib/sessao';

function LinkLoja({ loja }: { loja: LojaResumo }) {
  return <Link href={`/lojas/detalhe?id=${loja.id}`}>{loja.nome}</Link>;
}

export function ListaLojas() {
  const { pode } = useSessao();
  const [texto, setTexto] = useState('');
  // Só na memória, nunca na URL: a busca pode ser um CPF, e ele ficaria no histórico do navegador.
  const [consulta, setConsulta] = useState({ busca: '', pagina: 1 });
  const [dados, setDados] = useState<ListaLojasResposta | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    const controle = new AbortController();
    setErro(null);
    api
      .requisitar('/master/lojas', listaLojasRespostaSchema, {
        consulta,
        sinal: controle.signal,
      })
      .then((resposta) => {
        if (!controle.signal.aborted) setDados(resposta);
      })
      .catch((falha: unknown) => {
        if (controle.signal.aborted) return;
        // Sem a lista anterior, que pareceria ser o resultado desta busca.
        setDados(null);
        setErro(mensagemDeErro(falha));
      });
    return () => controle.abort();
  }, [consulta]);

  function buscar(evento: FormEvent) {
    evento.preventDefault();
    setConsulta({ busca: texto.trim(), pagina: 1 });
  }

  function limpar() {
    setTexto('');
    setConsulta({ busca: '', pagina: 1 });
  }

  return (
    <>
      <div className="cabecalho-pagina">
        <h1>Lojas</h1>
        {pode('lojas.cadastrar') ? (
          <Link href="/lojas/nova" className={classesBotao('primario')}>
            Cadastrar loja
          </Link>
        ) : null}
      </div>

      <form
        role="search"
        className="linha"
        onSubmit={buscar}
        style={{ marginBottom: 'var(--espaco-4)' }}
      >
        <Campo id="busca" rotulo="Nome, subdomínio, CPF ou CNPJ">
          {(atributos) => (
            <input
              {...atributos}
              type="search"
              autoComplete="off"
              maxLength={120}
              value={texto}
              onChange={(evento) => setTexto(evento.target.value)}
            />
          )}
        </Campo>
        <Botao type="submit">Buscar</Botao>
        {consulta.busca ? (
          <Botao variante="discreto" onClick={limpar}>
            Limpar busca
          </Botao>
        ) : null}
      </form>

      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      {!dados && !erro ? <Carregando /> : null}
      {dados ? (
        <>
          <ListaCartoes
            itens={dados.itens}
            chave={(loja) => loja.id}
            legenda="Lojas"
            vazio={consulta.busca ? 'Nenhuma loja encontrada.' : 'Nenhuma loja cadastrada ainda.'}
            colunas={[
              { titulo: 'Loja', celula: (loja) => <LinkLoja loja={loja} /> },
              { titulo: 'Subdomínio', celula: (loja) => loja.subdominio },
              { titulo: 'Documento', celula: (loja) => loja.documentoMascarado },
              { titulo: 'Situação', celula: (loja) => <SeloStatus status={loja.status} /> },
              { titulo: 'Cadastro', celula: (loja) => formatarDataHora(loja.criadaEm) },
            ]}
          />
          {dados.total > 0 ? (
            <Paginacao
              pagina={dados.pagina}
              porPagina={dados.porPagina}
              total={dados.total}
              aoMudar={(pagina) => setConsulta({ ...consulta, pagina })}
            />
          ) : null}
        </>
      ) : null}
    </>
  );
}
