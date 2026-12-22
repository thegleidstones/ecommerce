import { formatarNumero } from './formatos.js';
import { Botao } from './botao.js';

export function Paginacao({
  pagina,
  porPagina,
  total,
  aoMudar,
}: {
  pagina: number;
  porPagina: number;
  total: number;
  aoMudar: (pagina: number) => void;
}) {
  const paginas = Math.max(1, Math.ceil(total / porPagina));
  return (
    <nav className="paginacao" aria-label="Paginação">
      <Botao disabled={pagina <= 1} onClick={() => aoMudar(pagina - 1)}>
        Anterior
      </Botao>
      <p aria-live="polite">
        Página {formatarNumero(pagina)} de {formatarNumero(paginas)} ({formatarNumero(total)}{' '}
        {total === 1 ? 'item' : 'itens'})
      </p>
      <Botao disabled={pagina >= paginas} onClick={() => aoMudar(pagina + 1)}>
        Próxima
      </Botao>
    </nav>
  );
}
