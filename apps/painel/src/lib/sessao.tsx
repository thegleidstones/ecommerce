'use client';

import {
  type AcessoAssistidoResposta,
  acessoAssistidoEncerradoSchema,
  acessoAssistidoRespostaSchema,
  lojistaPode,
  type PermissaoLojista,
  type SessaoLojistaResposta,
  sessaoLojistaRespostaSchema,
} from '@ecommerce/contratos';
import { Aviso, Botao } from '@ecommerce/ui/painel';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import { irParaFim, lerAcesso, lerFim } from './acesso-assistido';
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

type AcessoAberto = NonNullable<AcessoAssistidoResposta['acesso']>;

interface SessaoComum {
  /** Esconde ações que o papel não pode fazer (a API confere de novo). */
  pode: (permissao: PermissaoLojista) => boolean;
}

export interface SessaoLojista extends SessaoComum {
  tipo: 'lojista';
  usuario: SessaoLojistaResposta['usuario'];
  lojas: SessaoLojistaResposta['lojas'];
  loja: LojaDaSessao;
  sair: () => Promise<void>;
  trocarLoja: () => void;
}

/** Alguém da equipe da plataforma no acesso assistido (decisão 0011): sem usuário nem papel de lojista. */
export interface SessaoEquipe extends SessaoComum {
  tipo: 'equipe';
  loja: AcessoAberto['loja'];
  /** Fim do acesso no relógio deste computador (ms), contado do que faltava ao receber a resposta. */
  fimEm: number;
}

export type Sessao = SessaoLojista | SessaoEquipe;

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
  | { tipo: 'pronta'; dados: SessaoLojistaResposta; loja: LojaDaSessao }
  | { tipo: 'equipe'; acesso: AcessoAberto; fimEm: number };

/** O cliente da API já está saindo da página: 401 e, no acesso assistido, o 403 do acesso encerrado. */
function jaEstaSaindo(erro: unknown): boolean {
  if (!(erro instanceof ErroApi)) return false;
  return erro.status === 401 || acessoAssistidoEncerradoSchema.safeParse(erro.corpo).success;
}

/**
 * Carrega a sessão (cookie da API) e a loja escolhida. Sem sessão, o cliente da API leva a
 * /entrar; sem loja escolhida válida, a própria /entrar mostra a escolha. Com um acesso assistido na
 * aba, vale só ele: nem a sessão de lojista da mesma pessoa, nem o `?loja=` de um link.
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
    const aoFalhar = (erro: unknown) => {
      if (!ativo || jaEstaSaindo(erro)) return;
      setEstado({ tipo: 'erro', mensagem: mensagemDeErro(erro) });
    };
    const desmontar = () => {
      ativo = false;
    };
    if (lerAcesso()) {
      api
        .requisitar('/painel/acesso-assistido', acessoAssistidoRespostaSchema)
        .then(({ acesso }) => {
          if (!ativo) return;
          if (!acesso) {
            irParaFim('invalido');
            return;
          }
          const fimEm = Date.now() + acesso.restanteSegundos * 1000;
          setEstado({ tipo: 'equipe', acesso, fimEm });
        })
        .catch(aoFalhar);
      return desmontar;
    }
    const fim = lerFim();
    if (fim) {
      irParaFim(fim);
      return desmontar;
    }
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
      .catch(aoFalhar);
    return desmontar;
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

  if (estado.tipo === 'equipe') {
    const { acesso, fimEm } = estado;
    const sessao: SessaoEquipe = {
      tipo: 'equipe',
      loja: acesso.loja,
      fimEm,
      pode: (permissao) => acesso.permissoes.includes(permissao),
    };
    return <ContextoSessao.Provider value={sessao}>{children}</ContextoSessao.Provider>;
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
  const sessao: SessaoLojista = {
    tipo: 'lojista',
    usuario: dados.usuario,
    lojas: dados.lojas,
    loja,
    pode: (permissao) => lojistaPode(loja.papel, permissao),
    sair: () => sair(),
    trocarLoja,
  };
  return <ContextoSessao.Provider value={sessao}>{children}</ContextoSessao.Provider>;
}
