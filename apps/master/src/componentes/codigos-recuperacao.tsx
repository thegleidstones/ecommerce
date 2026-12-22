'use client';

import { Botao } from '@ecommerce/ui/painel';
import { useEffect, useState } from 'react';
import { TituloEtapa } from './titulo-etapa';

/** Códigos novos, mostrados uma vez. Quem usa este componente os guarda só na memória. */
export function CodigosRecuperacao({
  codigos,
  substituiram = false,
  rotuloSeguir,
  aoSeguir,
}: {
  codigos: string[];
  /** Tomaram o lugar de outros, que já não valem. */
  substituiram?: boolean;
  rotuloSeguir: string;
  aoSeguir: () => void;
}) {
  const [guardou, setGuardou] = useState(false);

  // A API não mostra os códigos de novo: fechar ou recarregar antes de guardar pede confirmação.
  useEffect(() => {
    if (guardou) return;
    const aoFechar = (evento: BeforeUnloadEvent) => evento.preventDefault();
    window.addEventListener('beforeunload', aoFechar);
    return () => window.removeEventListener('beforeunload', aoFechar);
  }, [guardou]);

  return (
    <section className="pilha">
      <TituloEtapa>Guarde os códigos de recuperação</TituloEtapa>
      <p>
        Sem o celular, só um destes códigos deixa você entrar. Cada um vale uma vez, e eles{' '}
        <strong>não aparecem de novo</strong>. Guarde em um gerenciador de senhas ou em papel.
      </p>
      {substituiram ? (
        <p>
          Os códigos anteriores já não valem. Se sair desta tela sem guardar estes, gere outros.
        </p>
      ) : null}
      <ul className="codigos" aria-label="Códigos de recuperação">
        {codigos.map((codigo) => (
          <li key={codigo}>{codigo}</li>
        ))}
      </ul>
      <label className="caixa">
        <input
          type="checkbox"
          checked={guardou}
          onChange={(evento) => setGuardou(evento.target.checked)}
        />
        Guardei os códigos
      </label>
      <Botao variante="primario" disabled={!guardou} onClick={aoSeguir}>
        {rotuloSeguir}
      </Botao>
    </section>
  );
}
