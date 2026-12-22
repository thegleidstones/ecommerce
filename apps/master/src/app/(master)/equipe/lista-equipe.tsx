'use client';

import { listaEquipeRespostaSchema, type PessoaEquipe } from '@ecommerce/contratos';
import {
  Aviso,
  Carregando,
  classesBotao,
  formatarDataHora,
  ListaCartoes,
} from '@ecommerce/ui/painel';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { SeloSituacao } from '../../../componentes/selo-situacao';
import { api, mensagemDeErro } from '../../../lib/api';
import { useSessao } from '../../../lib/sessao';
import { ROTULO_PAPEL } from '../../../lib/textos';

export function ListaEquipe() {
  const { usuario } = useSessao();
  const [pessoas, setPessoas] = useState<PessoaEquipe[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    const controle = new AbortController();
    api
      .requisitar('/master/equipe', listaEquipeRespostaSchema, { sinal: controle.signal })
      .then(({ itens }) => {
        if (!controle.signal.aborted) setPessoas(itens);
      })
      .catch((falha: unknown) => {
        if (!controle.signal.aborted) setErro(mensagemDeErro(falha));
      });
    return () => controle.abort();
  }, []);

  return (
    <>
      <div className="cabecalho-pagina">
        <h1>Equipe</h1>
        <Link href="/equipe/nova" className={classesBotao('primario')}>
          Adicionar pessoa
        </Link>
      </div>
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      {!pessoas && !erro ? <Carregando /> : null}
      {pessoas ? (
        <ListaCartoes
          itens={pessoas}
          chave={(pessoa) => pessoa.id}
          legenda="Equipe"
          colunas={[
            {
              titulo: 'Nome',
              celula: (pessoa) => (
                <>
                  <Link href={`/equipe/detalhe?id=${pessoa.id}`}>{pessoa.nome}</Link>
                  {pessoa.id === usuario.id ? ' (você)' : null}
                </>
              ),
            },
            { titulo: 'E-mail', celula: (pessoa) => pessoa.email },
            { titulo: 'Papel', celula: (pessoa) => ROTULO_PAPEL[pessoa.papel] },
            { titulo: 'Situação', celula: (pessoa) => <SeloSituacao pessoa={pessoa} /> },
            { titulo: 'Cadastro', celula: (pessoa) => formatarDataHora(pessoa.criadaEm) },
          ]}
        />
      ) : null}
    </>
  );
}
