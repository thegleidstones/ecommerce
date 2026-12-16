import type { ReactNode } from 'react';

/**
 * Barra de ações do formulário: presa ao rodapé no celular e no fim do formulário (sticky) a
 * partir de 768 px. A situação ("Alterações não salvas") é anunciada sem roubar o foco.
 */
export function BarraSalvar({ situacao, children }: { situacao?: ReactNode; children: ReactNode }) {
  return (
    <div className="barra-salvar">
      <p className="barra-salvar-situacao" aria-live="polite">
        {situacao}
      </p>
      {children}
    </div>
  );
}
