'use client';

import {
  lojistaPode,
  type PermissaoLojista,
  type SessaoLojistaResposta,
  sessaoLojistaRespostaSchema,
} from '@ecommerce/contratos';
import { Aviso, Botao } from '@ecommerce/ui/painel';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import {
  api,
  ErroApi,
  guardarLojaEscolhida,
  iniciarSaida,
  irParaEntrar,
  lerLojaEscolhida,
  mensagemDeErro,
  pedirEntrada,
} from './api';
import { lojaDoLink } from './destino';

export type LojaDaSessao = SessaoLojistaResposta['lojas'][number];

export interface Sessao {
  usuario: SessaoLojistaResposta['usuario'];
  lojas: SessaoLojistaResposta['lojas'];
  loja: LojaDaSessao;
  /** Esconde ações que o papel não pode fazer (a API confere de novo). */
  pode: (permissao: PermissaoLojista) => boolean;
  sair: () => Promise<void>;
  trocarLoja: () => void;
}

const ContextoSessao = createContext<Sessao | null>(null);

export function useSessao(): Sessao {
  const sessao = useContext(ContextoSessao);
  if (!sessao) throw new Error('useSessao fora do ProvedorSessao');
  return sessao;
}

export function buscarSessao(semRedirecionar = false): Promise<SessaoLojistaResposta> {
  return api.requisitar('/painel/auth/sessao', sessaoLojistaRespostaSchema, { semRedirecionar });
}

export async function sair(consulta = ''): Promise<void> {
  iniciarSaida();
  // Mesmo sem conseguir avisar a API, a tela sai (o cookie expira sozinho).
  await api
    .executar('/painel/auth/sair', { metodo: 'POST', semRedirecionar: true })
    .catch(() => undefined);
  irParaEntrar(consulta);
}

type Estado =
  | { tipo: 'carregando' }
  | { tipo: 'erro'; mensagem: string }
  | { tipo: 'pronta'; dados: SessaoLojistaResposta; loja: LojaDaSessao };

/**
 * Carrega a sessão (cookie da API) e a loja escolhida. Sem sessão, o cliente da API leva a
 * /entrar; sem loja escolhida válida, a própria /entrar mostra a escolha.
 */
export function ProvedorSessao({
  children,
  carregando,
}: {
  children: ReactNode;
  carregando: ReactNode;
}) {
  const [estado, setEstado] = useState<Estado>({ tipo: 'carregando' });

  useEffect(() => {
    let ativo = true;
    buscarSessao()
      .then((dados) => {
        if (!ativo) return;
        const { lojas } = dados;
        // O link de um e-mail diz a loja, e ela vale mais que a escolhida antes nesta aba.
        const loja =
          lojaDoLink(window.location.search, lojas) ??
          lojas.find((l) => l.id === lerLojaEscolhida()) ??
          (lojas.length === 1 ? lojas[0] : undefined);
        if (!loja) {
          pedirEntrada();
          return;
        }
        guardarLojaEscolhida(loja.id);
        setEstado({ tipo: 'pronta', dados, loja });
      })
      .catch((erro: unknown) => {
        if (!ativo) return;
        // 401 já está indo para /entrar.
        if (erro instanceof ErroApi && erro.status === 401) return;
        setEstado({ tipo: 'erro', mensagem: mensagemDeErro(erro) });
      });
    return () => {
      ativo = false;
    };
  }, []);

  // Voltar do navegador pode restaurar a tela de uma loja com outra já escolhida nesta aba, e o que
  // se salvasse iria para a outra: recarregar concilia as duas.
  useEffect(() => {
    const aoMostrar = (evento: PageTransitionEvent) => {
      if (evento.persisted) window.location.reload();
    };
    window.addEventListener('pageshow', aoMostrar);
    return () => window.removeEventListener('pageshow', aoMostrar);
  }, []);

  const trocarLoja = useCallback(() => irParaEntrar(), []);

  if (estado.tipo === 'carregando') return carregando;
  if (estado.tipo === 'erro') {
    return (
      <main className="conteudo-estreito">
        <div className="aviso aviso-erro" role="alert">
          <p>{estado.mensagem}</p>
        </div>
        <button type="button" className="botao" onClick={() => window.location.reload()}>
          Tentar de novo
        </button>
      </main>
    );
  }

  const { dados, loja } = estado;
  // A API recusa todas as rotas da loja suspensa: sem isto, cada página abriria com um erro.
  if (loja.status === 'suspensa') {
    return (
      <main className="conteudo-estreito">
        <h1>{loja.nome}</h1>
        <Aviso tipo="alerta" titulo="Loja suspensa.">
          <p>Fale com a equipe da plataforma.</p>
        </Aviso>
        <div className="linha">
          {dados.lojas.length > 1 ? <Botao onClick={trocarLoja}>Trocar loja</Botao> : null}
          <Botao onClick={() => void sair()}>Sair</Botao>
        </div>
      </main>
    );
  }
  const sessao: Sessao = {
    usuario: dados.usuario,
    lojas: dados.lojas,
    loja,
    pode: (permissao) => lojistaPode(loja.papel, permissao),
    sair: () => sair(),
    trocarLoja,
  };
  return <ContextoSessao.Provider value={sessao}>{children}</ContextoSessao.Provider>;
}
