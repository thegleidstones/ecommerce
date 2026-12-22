'use client';

import {
  type PermissaoEquipe,
  type SessaoEquipeResposta,
  sessaoEquipeRespostaSchema,
} from '@ecommerce/contratos';
import { Aviso, Botao } from '@ecommerce/ui/painel';
import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';
import { api, ErroApi, irParaEntrar, mensagemDeErro } from './api';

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

/** Carrega a sessão da equipe (cookie da API). Sem sessão, o cliente da API leva a /entrar. */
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
        // 401 já está indo para /entrar.
        if (!ativo || (falha instanceof ErroApi && falha.status === 401)) return;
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
