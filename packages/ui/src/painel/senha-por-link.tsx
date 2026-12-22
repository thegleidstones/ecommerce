'use client';

import { type ReactNode, useEffect, useState } from 'react';
import { type ClienteApi, ErroApi } from './api.js';
import { Aviso, Carregando } from './aviso.js';
import { FormularioSenha } from './formulario-senha.js';
import { lerTokenDoLink } from './senha.js';

type Etapa =
  { tipo: 'lendo' } | { tipo: 'formulario'; token: string } | { tipo: 'incompleto' | 'recusado' };

export interface PropsSenhaPorLink {
  api: ClienteApi;
  /** Rota da API que recebe o token e a senha. */
  rota: string;
  /** Nome do token no fragmento do link e no corpo da requisição. */
  parametro: 'convite' | 'token';
  rotuloBotao: string;
  /**
   * Senha gravada: encerra a sessão deste navegador, que pode ser de outra pessoa, e leva à entrada.
   * Não pode falhar: o link já foi usado.
   */
  aoConcluir: () => Promise<void>;
  textoRecusado: string;
  textoIncompleto: string;
  /** Saída para quem não tem um link que valha. */
  children: ReactNode;
}

/**
 * Senha nova por um link (convite do dono, redefinição e acesso da equipe). O token vem no fragmento, sai
 * da barra de endereço logo ao montar e fica só em memória.
 */
export function SenhaPorLink({
  api,
  rota,
  parametro,
  rotuloBotao,
  aoConcluir,
  textoRecusado,
  textoIncompleto,
  children,
}: PropsSenhaPorLink) {
  const [etapa, setEtapa] = useState<Etapa>({ tipo: 'lendo' });

  useEffect(() => {
    function ler() {
      const token = lerTokenDoLink(window.location.hash, parametro);
      if (window.location.hash) {
        window.history.replaceState(null, '', window.location.pathname);
      }
      // O StrictMode roda o efeito duas vezes: a segunda lê a URL já limpa e mantém o que havia.
      setEtapa((atual) => {
        if (token) return { tipo: 'formulario', token };
        return atual.tipo === 'lendo' ? { tipo: 'incompleto' } : atual;
      });
    }
    ler();
    // Outro link colado na mesma aba muda só o fragmento, sem recarregar a página.
    window.addEventListener('hashchange', ler);
    return () => window.removeEventListener('hashchange', ler);
  }, [parametro]);

  if (etapa.tipo === 'lendo') return <Carregando />;

  if (etapa.tipo === 'formulario') {
    const { token } = etapa;
    return (
      <FormularioSenha
        // Outro link começa com o formulário vazio.
        key={token}
        rotuloBotao={rotuloBotao}
        aoEnviar={async (senha) => {
          try {
            await api.executar(rota, {
              metodo: 'POST',
              corpo: { [parametro]: token, senha },
              semRedirecionar: true,
            });
          } catch (falha) {
            // 400 sem campo apontado é o link recusado; com campo, é a senha.
            if (falha instanceof ErroApi && falha.status === 400 && !falha.problemas.length) {
              setEtapa({ tipo: 'recusado' });
              return;
            }
            throw falha;
          }
          await aoConcluir();
        }}
      />
    );
  }

  return (
    <>
      <Aviso
        tipo="erro"
        titulo={etapa.tipo === 'recusado' ? 'Este link não vale mais.' : 'Link incompleto.'}
      >
        <p>{etapa.tipo === 'recusado' ? textoRecusado : textoIncompleto}</p>
      </Aviso>
      {children}
    </>
  );
}
