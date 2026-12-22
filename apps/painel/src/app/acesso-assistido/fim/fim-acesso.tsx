'use client';

import { useEffect, useRef, useState } from 'react';
import { Botao } from '../../../componentes/botao';
import { type MotivoFim, motivoFimSchema } from '../../../lib/acesso-assistido';
import { irParaEntrar } from '../../../lib/api';

const TEXTOS: Record<MotivoFim, { titulo: string; texto: string }> = {
  encerrado: {
    titulo: 'Acesso de suporte encerrado',
    texto: 'Você encerrou o acesso ao painel desta loja.',
  },
  tempo: {
    titulo: 'O tempo do acesso acabou',
    texto: 'Cada acesso vale por 60 minutos. O que não foi salvo se perdeu.',
  },
  sessao: {
    titulo: 'Sua sessão no Master terminou',
    texto: 'O acesso ao painel da loja depende dela. Entre no Master de novo para continuar.',
  },
  invalido: {
    titulo: 'O acesso de suporte terminou',
    texto: 'Ele venceu, foi encerrado ou foi trocado por outro acesso seu a esta loja.',
  },
};

/** Fim do acesso assistido. O endereço traz só o motivo, de uma lista fixa. */
export function FimAcesso() {
  const [motivo, setMotivo] = useState<MotivoFim | null>(null);
  const titulo = useRef<HTMLHeadingElement>(null);

  // Export estático: a consulta só existe no navegador.
  useEffect(() => {
    const lido = new URLSearchParams(window.location.search).get('motivo');
    setMotivo(motivoFimSchema.safeParse(lido).data ?? 'invalido');
  }, []);

  useEffect(() => {
    if (motivo) titulo.current?.focus();
  }, [motivo]);

  if (!motivo) return null;
  return (
    <>
      <h1 ref={titulo} tabIndex={-1}>
        {TEXTOS[motivo].titulo}
      </h1>
      <p>{TEXTOS[motivo].texto}</p>
      <p>Você já pode fechar esta aba. Para outro acesso, use “Acessar painel” no Master.</p>
      <Botao variante="discreto" onClick={() => irParaEntrar()}>
        Usar esta aba como lojista
      </Botao>
    </>
  );
}
