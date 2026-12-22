'use client';

import {
  lojistaPode,
  type PermissaoLojista,
  type SessaoLojistaResposta,
  sessaoLojistaRespostaSchema,
} from '@ecommerce/contratos';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import {
  api,
  ErroApi,
  guardarLojaEscolhida,
  irParaEntrar,
  lerLojaEscolhida,
  mensagemDeErro,
} from './api';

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
  // Mesmo sem conseguir avisar a API, a tela sai (o cookie expira sozinho).
  await api
    .executar('/painel/auth/sair', { metodo: 'POST', semRedirecionar: true })
    .catch(() => undefined);
  guardarLojaEscolhida(null);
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
        let loja = dados.lojas.find((l) => l.id === lerLojaEscolhida());
        if (!loja && dados.lojas.length === 1) {
          loja = dados.lojas[0];
          guardarLojaEscolhida(loja!.id);
        }
        if (!loja) {
          irParaEntrar();
          return;
        }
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

  const trocarLoja = useCallback(() => {
    guardarLojaEscolhida(null);
    irParaEntrar();
  }, []);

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
