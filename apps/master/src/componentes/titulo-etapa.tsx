'use client';

import { type ReactNode, useEffect, useRef } from 'react';

/** Título que recebe o foco quando a etapa aparece: quem usa leitor de tela percebe a troca. */
export function TituloEtapa({ children }: { children: ReactNode }) {
  const titulo = useRef<HTMLHeadingElement>(null);
  useEffect(() => titulo.current?.focus(), []);
  return (
    <h2 ref={titulo} tabIndex={-1}>
      {children}
    </h2>
  );
}
