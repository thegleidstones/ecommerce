import type { ButtonHTMLAttributes } from 'react';
import { classes } from './formatos.js';

export interface BotaoProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variante?: 'primario' | 'secundario';
  /** Ocupa a largura toda (comum no celular). */
  largo?: boolean;
}

export function Botao({
  variante = 'primario',
  largo = false,
  className,
  type = 'button',
  ...resto
}: BotaoProps) {
  return (
    <button
      type={type}
      className={classes(
        'ui-botao',
        `ui-botao--${variante}`,
        largo && 'ui-botao--largo',
        className,
      )}
      {...resto}
    />
  );
}
