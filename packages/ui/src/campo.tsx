import { type InputHTMLAttributes, useId } from 'react';
import { classes } from './formatos.js';

export interface CampoProps extends InputHTMLAttributes<HTMLInputElement> {
  rotulo: string;
  /** Mensagem de erro (liga aria-invalid e aria-describedby). */
  erro?: string | null;
  dica?: string;
}

export function Campo({ rotulo, erro, dica, id, className, ...resto }: CampoProps) {
  const gerado = useId();
  const idCampo = id ?? gerado;
  const idDica = dica ? `${idCampo}-dica` : undefined;
  const idErro = erro ? `${idCampo}-erro` : undefined;
  const descrito = [idDica, idErro].filter(Boolean).join(' ') || undefined;
  return (
    <div className={classes('ui-campo', className)}>
      <label className="ui-campo__rotulo" htmlFor={idCampo}>
        {rotulo}
      </label>
      <input
        id={idCampo}
        className="ui-campo__entrada"
        aria-invalid={erro ? true : undefined}
        aria-describedby={descrito}
        {...resto}
      />
      {dica ? (
        <p id={idDica} className="ui-campo__dica">
          {dica}
        </p>
      ) : null}
      {erro ? (
        <p id={idErro} className="ui-campo__erro" role="alert">
          {erro}
        </p>
      ) : null}
    </div>
  );
}
