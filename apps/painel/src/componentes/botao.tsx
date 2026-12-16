import type { ButtonHTMLAttributes } from 'react';

type Variante = 'primario' | 'secundario' | 'perigo' | 'discreto';

type PropsBotao = ButtonHTMLAttributes<HTMLButtonElement> & {
  variante?: Variante;
  ocupado?: boolean;
};

export function classesBotao(variante: Variante = 'secundario'): string {
  return variante === 'secundario' ? 'botao' : `botao botao-${variante}`;
}

/** Botão com alvo de toque de 44 px. `ocupado` desabilita e avisa leitores de tela. */
export function Botao({
  variante = 'secundario',
  ocupado = false,
  type = 'button',
  className,
  disabled,
  children,
  ...resto
}: PropsBotao) {
  return (
    <button
      {...resto}
      type={type}
      className={[classesBotao(variante), className].filter(Boolean).join(' ')}
      disabled={disabled || ocupado}
      aria-busy={ocupado || undefined}
    >
      {children}
    </button>
  );
}
