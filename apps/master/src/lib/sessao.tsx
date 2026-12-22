'use client';

import {
  type PermissaoEquipe,
  type SessaoEquipeResposta,
  sessaoEquipeRespostaSchema,
} from '@ecommerce/contratos';
import { Aviso, Botao } from '@ecommerce/ui/painel';
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { api, irParaEntrar, mensagemDeErro, sessaoNaoVale } from './api';

export interface Sessao {
  usuario: SessaoEquipeResposta['usuario'];
  /** Esconde o que o papel não pode fazer, pela resposta da API (que confere de novo). */
  pode: (permissao: PermissaoEquipe) => boolean;
}

const ContextoSessao = createContext<Sessao | null>(null);

export function useSessao(): Sessao {
  const sessao = useContext(ContextoSessao);
  if (!sessao) throw new Error('useSessao fora do ProvedorSessao');
  return sessao;
}

export function buscarSessao(semRedirecionar = false): Promise<SessaoEquipeResposta> {
  return api.requisitar('/master/auth/sessao', sessaoEquipeRespostaSchema, { semRedirecionar });
}

/**
 * Encerra a sessão. Lança o erro se a API não confirmar: a sessão continuaria aberta, e /entrar
 * voltaria direto para as lojas.
 */
export async function sair(): Promise<void> {
  await api.executar('/master/auth/sair', { metodo: 'POST', semRedirecionar: true });
  irParaEntrar();
}

/**
 * Depois de definir a senha por um link: encerra a sessão deste navegador, que pode ser de outra
 * pessoa. Segue mesmo se a API não confirmar: o link já foi usado, e /entrar com o aviso sempre pede
 * o login.
 */
export async function sairParaEntrar(consulta: string): Promise<void> {
  await api
    .executar('/master/auth/sair', { metodo: 'POST', semRedirecionar: true })
    .catch(() => undefined);
  irParaEntrar(consulta);
}

/**
 * O "voltar" do navegador pode restaurar a tela como estava, com dados de quem já saiu (ou o
 * segredo do segundo fator): recarregar confere a sessão de novo.
 */
export function useRecarregarAoRestaurar(): void {
  useEffect(() => {
    const aoMostrar = (evento: PageTransitionEvent) => {
      if (evento.persisted) window.location.reload();
    };
    window.addEventListener('pageshow', aoMostrar);
    return () => window.removeEventListener('pageshow', aoMostrar);
  }, []);
}

/**
 * Apaga da tela, ao sair da página, o que aparece uma vez só (link, códigos, segredo): a cópia que o
 * "voltar" restaura não pode tê-lo. Sem os códigos some também o aviso de `beforeunload`, que poderia
 * barrar a recarga.
 */
export function useEsquecerAoSair(esquecer: () => void): void {
  const atual = useRef(esquecer);
  useEffect(() => {
    atual.current = esquecer;
  });
  useEffect(() => {
    const aoSairDaPagina = (evento: PageTransitionEvent) => {
      if (evento.persisted) flushSync(() => atual.current());
    };
    window.addEventListener('pagehide', aoSairDaPagina);
    return () => window.removeEventListener('pagehide', aoSairDaPagina);
  }, []);
}

/** Carrega a sessão da equipe (cookie da API). Sem sessão que valha, leva a /entrar. */
export function ProvedorSessao({
  children,
  carregando,
}: {
  children: ReactNode;
  carregando: ReactNode;
}) {
  const [dados, setDados] = useState<SessaoEquipeResposta | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  useRecarregarAoRestaurar();

  useEffect(() => {
    let ativo = true;
    buscarSessao()
      .then((resposta) => {
        if (ativo) setDados(resposta);
      })
      .catch((falha: unknown) => {
        if (!ativo) return;
        if (sessaoNaoVale(falha)) {
          irParaEntrar();
          return;
        }
        setErro(mensagemDeErro(falha));
      });
    return () => {
      ativo = false;
    };
  }, []);

  if (erro) {
    return (
      <main className="conteudo-estreito">
        <Aviso tipo="erro">{erro}</Aviso>
        <Botao onClick={() => window.location.reload()}>Tentar de novo</Botao>
      </main>
    );
  }
  if (!dados) return carregando;

  const sessao: Sessao = {
    usuario: dados.usuario,
    pode: (permissao) => dados.permissoes.includes(permissao),
  };
  return <ContextoSessao.Provider value={sessao}>{children}</ContextoSessao.Provider>;
}
