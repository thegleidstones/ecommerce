import type { ReactNode } from 'react';

/** Atributos que ligam o controle ao rótulo, à dica e à mensagem de erro. */
export interface AtributosCampo {
  id: string;
  'aria-invalid': true | undefined;
  'aria-describedby': string | undefined;
}

interface PropsCampo {
  id: string;
  rotulo: ReactNode;
  erro?: string | undefined;
  dica?: ReactNode;
  className?: string;
  children: (atributos: AtributosCampo) => ReactNode;
}

/**
 * Rótulo, controle, dica e erro. O erro e a dica ficam ligados ao controle por
 * `aria-describedby`, e o controle fica `aria-invalid` quando há erro.
 */
export function Campo({ id, rotulo, erro, dica, className, children }: PropsCampo) {
  const idDica = dica ? `${id}-dica` : undefined;
  const idErro = erro ? `${id}-erro` : undefined;
  const descritores = [idErro, idDica].filter(Boolean).join(' ') || undefined;
  return (
    <div className={['campo', className].filter(Boolean).join(' ')}>
      <label htmlFor={id}>{rotulo}</label>
      {children({ id, 'aria-invalid': erro ? true : undefined, 'aria-describedby': descritores })}
      {dica ? (
        <p id={idDica} className="dica">
          {dica}
        </p>
      ) : null}
      {erro ? (
        <p id={idErro} className="campo-erro">
          {erro}
        </p>
      ) : null}
    </div>
  );
}
