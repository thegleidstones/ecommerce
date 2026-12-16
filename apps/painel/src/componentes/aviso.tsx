import type { ReactNode } from 'react';

type TipoAviso = 'info' | 'erro' | 'alerta' | 'sucesso';

/** Mensagem em destaque. Erros usam `role="alert"`; o resto, `role="status"`. */
export function Aviso({
  tipo = 'info',
  titulo,
  children,
  id,
}: {
  tipo?: TipoAviso;
  titulo?: ReactNode;
  children?: ReactNode;
  id?: string;
}) {
  return (
    <div
      id={id}
      className={tipo === 'info' ? 'aviso' : `aviso aviso-${tipo}`}
      role={tipo === 'erro' ? 'alert' : 'status'}
    >
      {titulo ? (
        <p>
          <strong>{titulo}</strong>
        </p>
      ) : null}
      {children}
    </div>
  );
}

export function Carregando({ texto = 'Carregando…' }: { texto?: string }) {
  return (
    <p role="status" aria-live="polite">
      {texto}
    </p>
  );
}
