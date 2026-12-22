'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Aviso, Carregando } from '../../componentes/aviso';
import { Botao } from '../../componentes/botao';
import {
  type AcessoDaAba,
  conferirAcesso,
  guardarAcesso,
  lerAcessoDoLink,
} from '../../lib/acesso-assistido';
import { ErroApi, mensagemDeErro } from '../../lib/api';

interface Falha {
  titulo: string;
  texto: string;
  tentarDeNovo?: boolean;
}

const LINK_INCOMPLETO: Falha = {
  titulo: 'Link incompleto.',
  texto: 'Volte ao Master e use “Acessar painel” de novo.',
};
const TERMINADO: Falha = {
  titulo: 'Este acesso não vale mais.',
  texto: 'Ele venceu ou foi encerrado. Volte ao Master e use “Acessar painel” de novo.',
};

function falhaDe(erro: unknown): Falha {
  const status = erro instanceof ErroApi ? erro.status : 0;
  if (status === 401) {
    return {
      titulo: 'Sua sessão no Master terminou.',
      texto: 'Entre no Master e tente de novo.',
      tentarDeNovo: true,
    };
  }
  if (status === 403) return TERMINADO;
  return {
    titulo: 'Não foi possível abrir o painel.',
    texto: mensagemDeErro(erro),
    tentarDeNovo: true,
  };
}

/**
 * Entrada do acesso assistido (etapa 7, fatia 5b). Lê a loja e o acesso do fragmento, tira os dois da
 * barra de endereço e só os guarda depois de a API confirmar: um link ruim não altera a aba.
 */
export function EntradaAcesso() {
  const router = useRouter();
  const lido = useRef<{ acesso: AcessoDaAba | null } | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);

  const conferir = useCallback(
    async (acesso: AcessoDaAba, sinal: { ativo: boolean }) => {
      try {
        const resposta = await conferirAcesso(acesso);
        if (!sinal.ativo) return;
        if (!resposta.acesso) {
          setFalha(TERMINADO);
          return;
        }
        guardarAcesso(acesso);
        router.replace('/produtos');
      } catch (erro) {
        if (sinal.ativo) setFalha(falhaDe(erro));
      }
    },
    [router],
  );

  useEffect(() => {
    // O StrictMode roda o efeito duas vezes: a segunda leria a URL já limpa.
    if (!lido.current) {
      lido.current = { acesso: lerAcessoDoLink(window.location.hash) };
      window.history.replaceState(null, '', window.location.pathname);
    }
    const { acesso } = lido.current;
    if (!acesso) {
      setFalha(LINK_INCOMPLETO);
      return;
    }
    const sinal = { ativo: true };
    void conferir(acesso, sinal);
    return () => {
      sinal.ativo = false;
    };
  }, [conferir]);

  if (!falha) return <Carregando texto="Abrindo o painel da loja…" />;
  const acesso = lido.current?.acesso;
  return (
    <>
      <Aviso tipo="erro" titulo={falha.titulo}>
        <p>{falha.texto}</p>
      </Aviso>
      {falha.tentarDeNovo && acesso ? (
        <Botao
          variante="primario"
          onClick={() => {
            setFalha(null);
            void conferir(acesso, { ativo: true });
          }}
        >
          Tentar de novo
        </Botao>
      ) : null}
    </>
  );
}
