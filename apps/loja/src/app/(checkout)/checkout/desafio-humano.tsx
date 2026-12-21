'use client';

import { Botao } from '@ecommerce/ui';
import { useEffect, useRef, useState } from 'react';

/** O que a loja usa do api.js do Turnstile (render explícito). */
interface Turnstile {
  render(alvo: HTMLElement, opcoes: Record<string, unknown>): string | undefined;
  remove(id: string): void;
}
declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

const ENDERECO = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
/** Largura mínima do desafio normal; abaixo dela, o compacto. */
const LARGURA_MINIMA = 300;

let carregando: Promise<Turnstile> | null = null;

/** Carrega o api.js uma vez por documento. Falhou: a próxima chamada tenta de novo. */
function carregarTurnstile(): Promise<Turnstile> {
  carregando ??= new Promise<Turnstile>((resolver, recusar) => {
    const script = document.createElement('script');
    const falhar = () => {
      carregando = null;
      script.remove();
      recusar(new Error('Turnstile não carregou.'));
    };
    script.src = ENDERECO;
    script.async = true;
    // O nonce deste documento, que o Turnstile repassa ao que ele carrega. Não serve um nonce vindo
    // por props: depois de uma Server Action, seria o de outra resposta.
    script.nonce = document.querySelector<HTMLScriptElement>('script[nonce]')?.nonce ?? '';
    script.onload = () => (window.turnstile ? resolver(window.turnstile) : falhar());
    script.onerror = falhar;
    document.head.append(script);
  });
  return carregando;
}

interface Props {
  chaveSite: string;
  /** Há um token válido para enviar (volta a false quando ele vence ou o desafio sai da página). */
  aoMudar: (pronto: boolean) => void;
}

/**
 * Desafio anti-robô do checkout (Turnstile; decisão 0006). O token vale 5 min e uma vez: fica no
 * campo oculto daqui e some quando o formulário remonta, o que traz um desafio novo a cada resposta.
 */
export function DesafioHumano({ chaveSite, aoMudar }: Props) {
  const alvo = useRef<HTMLDivElement>(null);
  const [token, setToken] = useState('');
  const [falhou, setFalhou] = useState(false);
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    let ativo = true;
    let remover = () => {};
    const mudar = (novo: string) => {
      if (!ativo) return;
      setToken(novo);
      aoMudar(novo !== '');
      if (novo) setFalhou(false);
    };
    const falhar = () => {
      mudar('');
      if (ativo) setFalhou(true);
      return true;
    };

    carregarTurnstile().then((turnstile) => {
      const elemento = alvo.current;
      if (!ativo || !elemento) return;
      const id = turnstile.render(elemento, {
        sitekey: chaveSite,
        // Conferida pela API (ACAO_CHECKOUT).
        action: 'checkout',
        language: 'pt-br',
        // A loja é clara mesmo com o sistema no modo escuro.
        theme: 'light',
        size: elemento.clientWidth < LARGURA_MINIMA ? 'compact' : 'flexible',
        // O campo oculto é o do React, abaixo.
        'response-field': false,
        callback: mudar,
        // O próprio Turnstile renova o desafio vencido e tenta de novo depois de um erro.
        'expired-callback': () => mudar(''),
        'timeout-callback': () => mudar(''),
        'error-callback': falhar,
        'unsupported-callback': falhar,
      });
      if (id) remover = () => turnstile.remove(id);
      else falhar();
    }, falhar);

    return () => {
      ativo = false;
      remover();
      aoMudar(false);
    };
  }, [chaveSite, aoMudar, tentativa]);

  return (
    <div className="checkout__desafio">
      <input type="hidden" name="verificacaoHumana" value={token} />
      <div ref={alvo} className="checkout__desafio-alvo" />
      {falhou ? (
        <>
          <p className="checkout__alerta" role="alert">
            Não foi possível concluir a verificação de segurança. Confira sua conexão ou desative o
            bloqueador de anúncios nesta página.
          </p>
          <Botao
            type="button"
            variante="secundario"
            onClick={() => {
              setFalhou(false);
              setTentativa((atual) => atual + 1);
            }}
          >
            Tentar de novo
          </Botao>
        </>
      ) : null}
      <noscript>
        <p className="checkout__alerta">
          Para finalizar a compra, ative o JavaScript do navegador: ele é necessário para a
          verificação de segurança.
        </p>
      </noscript>
    </div>
  );
}
