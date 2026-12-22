'use client';

import { Botao } from '@ecommerce/ui/painel';
import { type ReactNode, useEffect, useRef, useState } from 'react';

interface PropsConfirmacao {
  /** Texto e botão antes de confirmar. */
  descricao: ReactNode;
  rotulo: string;
  /** O que aparece ao pedir a confirmação; `children` são os campos dela. */
  pergunta: ReactNode;
  children?: ReactNode;
  rotuloConfirmar: string;
  variante?: 'primario' | 'perigo';
  ocupado: boolean;
  /** Outra ação da tela em andamento. */
  desabilitado: boolean;
  /** Devolve false para continuar na confirmação (ex.: falta preencher um campo). */
  aoConfirmar: () => Promise<boolean>;
}

/**
 * Ação em dois passos. O botão clicado some: sem levar o foco à pergunta, e de volta ao botão em
 * "Voltar", quem usa o teclado se perde.
 */
export function Confirmacao({
  descricao,
  rotulo,
  pergunta,
  children,
  rotuloConfirmar,
  variante = 'primario',
  ocupado,
  desabilitado,
  aoConfirmar,
}: PropsConfirmacao) {
  const [confirmando, setConfirmando] = useState(false);
  const textoPergunta = useRef<HTMLParagraphElement>(null);
  const caixaBotao = useRef<HTMLDivElement>(null);
  const voltou = useRef(false);

  useEffect(() => {
    if (confirmando) {
      textoPergunta.current?.focus();
    } else if (voltou.current) {
      voltou.current = false;
      caixaBotao.current?.querySelector('button')?.focus();
    }
  }, [confirmando]);

  if (!confirmando) {
    return (
      <div ref={caixaBotao}>
        <p>{descricao}</p>
        <Botao disabled={desabilitado} onClick={() => setConfirmando(true)}>
          {rotulo}
        </Botao>
      </div>
    );
  }
  return (
    <div className="pilha">
      <p ref={textoPergunta} tabIndex={-1}>
        {pergunta}
      </p>
      {children}
      <div className="linha">
        <Botao
          variante={variante}
          ocupado={ocupado}
          disabled={desabilitado}
          onClick={() =>
            void aoConfirmar().then((concluida) => {
              if (concluida) setConfirmando(false);
            })
          }
        >
          {rotuloConfirmar}
        </Botao>
        <Botao
          disabled={desabilitado}
          onClick={() => {
            voltou.current = true;
            setConfirmando(false);
          }}
        >
          Voltar
        </Botao>
      </div>
    </div>
  );
}
