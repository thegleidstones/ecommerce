'use client';

import {
  autorAuditoriaSchema,
  type ListaAuditoriaResposta,
  listaAuditoriaRespostaSchema,
  type RegistroAuditoriaResposta,
} from '@ecommerce/contratos';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { Aviso, Carregando } from '../../../componentes/aviso';
import { Campo } from '../../../componentes/campo';
import { ListaCartoes } from '../../../componentes/lista-cartoes';
import { Paginacao } from '../../../componentes/paginacao';
import { clienteDaLoja, mensagemDeErro } from '../../../lib/api';
import { formatarDataHora } from '../../../lib/formatos';
import { linkDoRegistro, quemFez, ROTULO_AUTOR, textoDoRegistro } from '../../../lib/historico';
import { useSessao } from '../../../lib/sessao';

const POR_PAGINA = 20;

function lerConsulta(parametros: URLSearchParams) {
  const pagina = Number(parametros.get('pagina'));
  return {
    autor: autorAuditoriaSchema.safeParse(parametros.get('autor')).data,
    pagina: Number.isInteger(pagina) && pagina > 0 ? pagina : 1,
  };
}

function OQue({ registro }: { registro: RegistroAuditoriaResposta }) {
  const link = linkDoRegistro(registro);
  return (
    <>
      {textoDoRegistro(registro)}
      {link ? (
        <>
          {' · '}
          <Link href={link.href}>{link.rotulo}</Link>
        </>
      ) : null}
    </>
  );
}

/** Histórico da loja (etapa 7, fatia 5b): dono, gerente e a equipe no acesso assistido. */
export function Historico() {
  const { pode } = useSessao();
  return (
    <>
      <div className="cabecalho-pagina">
        <h1>Histórico</h1>
      </div>
      {pode('auditoria.ler') ? (
        <ListaHistorico />
      ) : (
        <Aviso tipo="alerta">Só o dono e o gerente veem o histórico da loja.</Aviso>
      )}
    </>
  );
}

function ListaHistorico() {
  const parametros = useSearchParams();
  const router = useRouter();
  const { loja } = useSessao();
  const api = useMemo(() => clienteDaLoja(loja.id), [loja.id]);
  const { autor, pagina } = lerConsulta(parametros);
  const [dados, setDados] = useState<ListaAuditoriaResposta | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    const controle = new AbortController();
    setErro(null);
    api
      .requisitar('/painel/auditoria', listaAuditoriaRespostaSchema, {
        consulta: { autor, pagina, porPagina: POR_PAGINA },
        sinal: controle.signal,
      })
      .then((resposta) => {
        if (!controle.signal.aborted) setDados(resposta);
      })
      .catch((falha: unknown) => {
        if (controle.signal.aborted) return;
        // Sem a lista anterior: ela seria de outro filtro ou de outra página.
        setDados(null);
        setErro(mensagemDeErro(falha));
      });
    return () => controle.abort();
  }, [api, autor, pagina]);

  function navegar(novoAutor: string, novaPagina: number) {
    const novos = new URLSearchParams();
    if (novoAutor) novos.set('autor', novoAutor);
    if (novaPagina > 1) novos.set('pagina', String(novaPagina));
    const texto = novos.toString();
    router.replace(texto ? `/historico?${texto}` : '/historico');
  }

  return (
    <>
      <p>O que mudou na loja, e quem mudou: pessoas da loja, equipe de suporte ou o sistema.</p>
      <div className="linha" style={{ marginBottom: 'var(--espaco-4)' }}>
        <Campo id="filtro-autor" rotulo="Quem fez">
          {(atributos) => (
            <select
              {...atributos}
              value={autor ?? ''}
              onChange={(evento) => navegar(evento.target.value, 1)}
            >
              <option value="">Todos</option>
              {autorAuditoriaSchema.options.map((opcao) => (
                <option key={opcao} value={opcao}>
                  {ROTULO_AUTOR[opcao]}
                </option>
              ))}
            </select>
          )}
        </Campo>
      </div>

      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      {!dados && !erro ? <Carregando /> : null}
      {dados ? (
        <>
          <ListaCartoes
            itens={dados.itens}
            chave={(r) => r.id}
            legenda="Histórico da loja"
            vazio={
              autor || pagina > 1 ? 'Nenhum registro encontrado.' : 'Nenhum registro por enquanto.'
            }
            colunas={[
              { titulo: 'Quando', celula: (r) => formatarDataHora(r.criadoEm) },
              { titulo: 'Quem', celula: quemFez },
              { titulo: 'O quê', celula: (r) => <OQue registro={r} /> },
            ]}
          />
          {dados.total > 0 ? (
            <Paginacao
              pagina={dados.pagina}
              porPagina={dados.porPagina}
              total={dados.total}
              aoMudar={(nova) => navegar(autor ?? '', nova)}
            />
          ) : null}
        </>
      ) : null}
    </>
  );
}
