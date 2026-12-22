import type { Key, ReactNode } from 'react';

export interface Coluna<T> {
  titulo: string;
  celula: (item: T) => ReactNode;
}

interface PropsListaCartoes<T> {
  itens: readonly T[];
  chave: (item: T) => Key;
  colunas: readonly Coluna<T>[];
  /** Título da tabela (lido pelo leitor de tela). */
  legenda: string;
  /** Cartão do celular; sem ele, o cartão lista as colunas. */
  cartao?: (item: T) => ReactNode;
  vazio?: ReactNode;
}

/**
 * Lista de leitura: cartões no celular, tabela a partir de 768 px (o CSS escolhe qual aparece;
 * a escondida fica com `display: none` e sai também da árvore de acessibilidade).
 */
export function ListaCartoes<T>({
  itens,
  chave,
  colunas,
  legenda,
  cartao,
  vazio,
}: PropsListaCartoes<T>) {
  if (itens.length === 0) return <p>{vazio ?? 'Nada por aqui ainda.'}</p>;
  return (
    <>
      <ul className="cartoes some-no-desktop" aria-label={legenda}>
        {itens.map((item) => (
          <li key={chave(item)} className="cartao">
            {cartao ? (
              cartao(item)
            ) : (
              <dl>
                {colunas.map((coluna) => (
                  <div key={coluna.titulo} style={{ display: 'contents' }}>
                    <dt>{coluna.titulo}</dt>
                    <dd>{coluna.celula(item)}</dd>
                  </div>
                ))}
              </dl>
            )}
          </li>
        ))}
      </ul>
      <table className="tabela">
        <caption className="so-leitor">{legenda}</caption>
        <thead>
          <tr>
            {colunas.map((coluna) => (
              <th key={coluna.titulo} scope="col">
                {coluna.titulo}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {itens.map((item) => (
            <tr key={chave(item)}>
              {colunas.map((coluna) => (
                <td key={coluna.titulo}>{coluna.celula(item)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
