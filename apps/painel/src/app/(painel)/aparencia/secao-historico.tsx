'use client';

import type { ListaVersoesTemaResposta, VersaoTemaResumo } from '@ecommerce/contratos';
import { useCallback, useEffect, useState } from 'react';
import { Aviso, Carregando } from '../../../componentes/aviso';
import { Botao } from '../../../componentes/botao';
import { Paginacao } from '../../../componentes/paginacao';
import { type ClienteApi, mensagemDeErro } from '../../../lib/api';
import { listarVersoesTema } from '../../../lib/aparencia';
import { formatarDataHora } from '../../../lib/formatos';

function textoIndisponiveis(quantidade: number): string {
  return quantidade === 1
    ? '1 imagem excluída: sairá ao restaurar.'
    : `${quantidade} imagens excluídas: sairão ao restaurar.`;
}

/**
 * Histórico de publicações (4c, fatia 4b): lista paginada, "Ver" na prévia e "Restaurar" para o
 * rascunho. Quem só consulta também lista e vê. A pergunta de confirmação e a chamada ficam com a
 * tela (que sabe o que está em edição).
 */
export function SecaoHistorico({
  api,
  chave,
  podeEditar,
  versaoVista,
  restaurando,
  ocupado,
  aoVer,
  aoRestaurar,
}: {
  api: ClienteApi;
  /** Muda quando a lista precisa ser relida (nova publicação, restauração recusada). */
  chave: string;
  podeEditar: boolean;
  /** Versão aberta na prévia agora (o botão "Ver" dela fica marcado). */
  versaoVista: number | null;
  /** Versão sendo restaurada (o botão dela mostra o andamento). */
  restaurando: number | null;
  /** A tela está salvando, publicando ou restaurando: nada de abrir ou restaurar agora. */
  ocupado: boolean;
  /** Abre a versão na prévia; devolve a mensagem de erro, se não deu. */
  aoVer: (versao: number) => Promise<string | null>;
  aoRestaurar: (versao: number) => void;
}) {
  const [pagina, setPagina] = useState(1);
  const [lista, setLista] = useState<ListaVersoesTemaResposta | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [erroVer, setErroVer] = useState<string | null>(null);
  const [abrindo, setAbrindo] = useState<number | null>(null);

  const carregar = useCallback(
    async (alvo: number, sinal: { cancelado: boolean }) => {
      try {
        const resposta = await listarVersoesTema(api, alvo);
        if (sinal.cancelado) return;
        // A última página pode ter ficado vazia (não acontece hoje, mas não custa).
        if (resposta.itens.length === 0 && alvo > 1) {
          setPagina(alvo - 1);
          return;
        }
        setLista(resposta);
        setErro(null);
      } catch (falha) {
        if (!sinal.cancelado) setErro(mensagemDeErro(falha));
      }
    },
    [api],
  );

  useEffect(() => {
    const sinal = { cancelado: false };
    void carregar(pagina, sinal);
    return () => {
      sinal.cancelado = true;
    };
  }, [carregar, pagina, chave]);

  async function ver(versao: number) {
    setAbrindo(versao);
    try {
      const falha = await aoVer(versao);
      setErroVer(falha);
    } finally {
      setAbrindo(null);
    }
  }

  function acoes(item: VersaoTemaResumo) {
    const bloqueado = !item.valida || abrindo !== null || ocupado;
    return (
      <div className="linha historico-acoes">
        <Botao
          variante={versaoVista === item.versao ? 'primario' : 'secundario'}
          aria-pressed={versaoVista === item.versao}
          ocupado={abrindo === item.versao}
          disabled={bloqueado}
          onClick={() => void ver(item.versao)}
          aria-label={`Ver a versão ${item.versao} na prévia`}
        >
          Ver
        </Botao>
        {podeEditar ? (
          <Botao
            ocupado={restaurando === item.versao}
            disabled={bloqueado}
            onClick={() => aoRestaurar(item.versao)}
            aria-label={`Restaurar a versão ${item.versao} para o rascunho`}
          >
            Restaurar
          </Botao>
        ) : null}
      </div>
    );
  }

  return (
    <section className="secao" aria-labelledby="titulo-historico">
      <h2 id="titulo-historico">Histórico</h2>
      <p className="dica">
        Cada publicação vira uma versão. Restaurar copia a versão para o rascunho: a loja só muda
        quando você publicar.
      </p>
      {erro ? <Aviso tipo="erro">{erro}</Aviso> : null}
      {erroVer ? <Aviso tipo="erro">{erroVer}</Aviso> : null}
      {!lista ? (
        erro ? null : (
          <Carregando />
        )
      ) : lista.total === 0 ? (
        <p>Nenhuma publicação ainda.</p>
      ) : (
        <>
          <ul className="cartoes historico" aria-label="Versões publicadas">
            {lista.itens.map((item) => (
              <li key={item.versao} className="cartao historico-item">
                <div className="historico-dados">
                  <p className="historico-titulo">
                    <strong>Versão {item.versao}</strong>
                    {item.atual ? <span className="etiqueta etiqueta-sucesso">Atual</span> : null}
                  </p>
                  <p className="dica">
                    Publicada em{' '}
                    <time dateTime={item.publicadoEm}>{formatarDataHora(item.publicadoEm)}</time>
                  </p>
                  {!item.valida ? (
                    <p className="dica">Formato antigo, não pode ser aberta.</p>
                  ) : item.imagensIndisponiveis > 0 ? (
                    <p className="dica historico-alerta">
                      {textoIndisponiveis(item.imagensIndisponiveis)}
                    </p>
                  ) : null}
                </div>
                {acoes(item)}
              </li>
            ))}
          </ul>
          {lista.total > lista.porPagina ? (
            <Paginacao
              pagina={lista.pagina}
              porPagina={lista.porPagina}
              total={lista.total}
              aoMudar={setPagina}
            />
          ) : null}
        </>
      )}
    </section>
  );
}
