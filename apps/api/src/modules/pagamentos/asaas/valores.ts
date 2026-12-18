/*
 * Conversões puras do adaptador Asaas (etapa 5, fatia 3b). O banco e o contrato guardam centavos
 * (inteiros); o Asaas usa reais com decimais. Toda conversão passa por aqui, com arredondamento.
 */

/** Centavos (inteiro positivo) para reais, como o Asaas espera em `value`. */
export function centavosParaReais(centavos: number): number {
  if (!Number.isSafeInteger(centavos) || centavos <= 0) {
    throw new RangeError('Valor em centavos inválido.');
  }
  return centavos / 100;
}

/** Reais do Asaas para centavos, arredondando o erro de ponto flutuante (0,1 + 0,2 → 30). */
export function reaisParaCentavos(reais: number): number {
  if (!Number.isFinite(reais) || reais < 0) throw new RangeError('Valor em reais inválido.');
  const centavos = Math.round(reais * 100);
  if (!Number.isSafeInteger(centavos)) throw new RangeError('Valor em reais inválido.');
  return centavos;
}

const DATA_SAO_PAULO = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/**
 * `dueDate` do Asaas (só a data, AAAA-MM-DD) para o instante em que o Pix vence: a data desse
 * instante no fuso de São Paulo (o do Asaas). Às 01:00 UTC ainda é o dia anterior em São Paulo.
 */
export function dataVencimento(instante: Date): string {
  if (Number.isNaN(instante.getTime())) throw new RangeError('Data de vencimento inválida.');
  return DATA_SAO_PAULO.format(instante);
}
