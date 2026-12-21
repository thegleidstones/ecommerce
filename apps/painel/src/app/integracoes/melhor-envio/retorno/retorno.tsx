'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Aviso, Carregando } from '../../../../componentes/aviso';
import { classesBotao } from '../../../../componentes/botao';
import { Moldura } from '../../../../componentes/moldura';
import { clienteDaLoja, ErroApi, mensagemDeErro } from '../../../../lib/api';
import { lerRetornoAutorizacao, type RetornoAutorizacao } from '../../../../lib/frete';
import { concluirAutorizacaoFrete } from '../../../../lib/integracoes';
import { useSessao } from '../../../../lib/sessao';

type Desfecho = { tipo: 'sucesso' | 'erro' | 'alerta'; titulo: string; texto: string };

const RECUSADA: Desfecho = {
  tipo: 'alerta',
  titulo: 'A loja não foi autorizada.',
  texto: 'A autorização foi recusada no Melhor Envio. Nada mudou por aqui.',
};

const INCOMPLETA: Desfecho = {
  tipo: 'erro',
  titulo: 'Link de retorno incompleto.',
  texto:
    'Este link não traz a autorização, ou ela já foi usada (a página foi recarregada?). Conecte de novo pela tela Integrações.',
};

const SEM_PERMISSAO: Desfecho = {
  tipo: 'erro',
  titulo: 'Sem permissão.',
  texto: 'Só o dono da loja conecta o Melhor Envio.',
};

/** Desfecho de uma falha ao concluir. */
function desfechoDaFalha(falha: unknown): Desfecho {
  const status = falha instanceof ErroApi ? falha.status : 0;
  if (status === 400) {
    return {
      tipo: 'erro',
      titulo: 'A autorização não vale mais.',
      texto: 'Ela venceu ou já foi usada. Conecte de novo pela tela Integrações.',
    };
  }
  if (status === 503) {
    return {
      tipo: 'erro',
      titulo: 'O Melhor Envio não respondeu.',
      texto: 'Conecte de novo em instantes pela tela Integrações.',
    };
  }
  if (status === 403) return SEM_PERMISSAO;
  return { tipo: 'erro', titulo: 'Não foi possível conectar.', texto: mensagemDeErro(falha) };
}

/**
 * Volta da autorização do Melhor Envio (etapa 5, fatia 8b). Lê `code`, `state` e `error` e os tira
 * da URL logo ao montar, antes de carregar a sessão; os valores ficam só em memória.
 */
export function Retorno() {
  const lido = useRef<RetornoAutorizacao | null>(null);
  const [retorno, setRetorno] = useState<RetornoAutorizacao | null>(null);

  useEffect(() => {
    // O StrictMode roda o efeito duas vezes: a segunda leria a URL já limpa.
    if (!lido.current) {
      lido.current = lerRetornoAutorizacao(window.location.search);
      window.history.replaceState(null, '', window.location.pathname);
    }
    setRetorno(lido.current);
  }, []);

  if (!retorno) {
    return (
      <main className="conteudo-estreito">
        <Carregando texto="Conectando o Melhor Envio…" />
      </main>
    );
  }
  return (
    <Moldura>
      <Conclusao retorno={retorno} />
    </Moldura>
  );
}

function Conclusao({ retorno }: { retorno: RetornoAutorizacao }) {
  const { loja, pode } = useSessao();
  const api = useMemo(() => clienteDaLoja(loja.id), [loja.id]);
  const podeGerir = pode('integracoes.gerir');
  const chamado = useRef(false);
  const [desfecho, setDesfecho] = useState<Desfecho | null>(() => {
    if (retorno.tipo === 'recusada') return RECUSADA;
    if (retorno.tipo === 'incompleta') return INCOMPLETA;
    return podeGerir ? null : SEM_PERMISSAO;
  });

  useEffect(() => {
    // O state é de uso único: uma chamada só, mesmo com o efeito rodando duas vezes.
    if (retorno.tipo !== 'autorizacao' || !podeGerir || chamado.current) return;
    chamado.current = true;
    concluirAutorizacaoFrete(api, retorno.dados)
      .then(() =>
        setDesfecho({
          tipo: 'sucesso',
          titulo: 'Melhor Envio conectado.',
          texto: 'Agora teste a conexão na tela Integrações.',
        }),
      )
      .catch((falha: unknown) => setDesfecho(desfechoDaFalha(falha)));
  }, [api, retorno, podeGerir]);

  return (
    <>
      <div className="cabecalho-pagina">
        <h1>Melhor Envio</h1>
      </div>
      {desfecho ? (
        <Aviso tipo={desfecho.tipo} titulo={desfecho.titulo}>
          <p>{desfecho.texto}</p>
        </Aviso>
      ) : (
        <Carregando texto="Concluindo a conexão…" />
      )}
      {desfecho ? (
        <p>
          <Link
            href="/integracoes"
            className={classesBotao(desfecho.tipo === 'sucesso' ? 'primario' : 'secundario')}
          >
            Ir para Integrações
          </Link>
        </p>
      ) : null}
    </>
  );
}
