const formatoReal = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

/** Centavos inteiros → "R$ 1.234,56". */
export function formatarCentavos(centavos: number): string {
  return formatoReal.format(centavos / 100);
}

export interface PrecoExibido {
  /** O que a pessoa paga. */
  atualCentavos: number;
  /** Preço cheio riscado ("de"), só quando há promoção válida. */
  cheioCentavos: number | null;
}

/**
 * Preço a mostrar a partir do preço e do promocional de uma variação. Promoção que não é menor que
 * o preço é ignorada (nunca mostra "de R$ 10 por R$ 12").
 */
export function precoExibido(
  precoCentavos: number,
  precoPromocionalCentavos: number | null | undefined,
): PrecoExibido {
  if (
    precoPromocionalCentavos !== null &&
    precoPromocionalCentavos !== undefined &&
    precoPromocionalCentavos < precoCentavos
  ) {
    return { atualCentavos: precoPromocionalCentavos, cheioCentavos: precoCentavos };
  }
  return { atualCentavos: precoCentavos, cheioCentavos: null };
}

/** Junta classes ignorando vazias. */
export function classes(...lista: (string | false | null | undefined)[]): string {
  return lista.filter(Boolean).join(' ');
}
