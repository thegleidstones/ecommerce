'use client';

/** Falha ao falar com a API (fora do ar, resposta fora do contrato). Sem detalhes técnicos. */
export default function Erro({ reset }: { error: Error; reset: () => void }) {
  return (
    <section className="vazio">
      <h1>Não foi possível carregar a página</h1>
      <p>Tente de novo em instantes.</p>
      <button type="button" className="ui-botao ui-botao--secundario" onClick={reset}>
        Tentar de novo
      </button>
    </section>
  );
}
