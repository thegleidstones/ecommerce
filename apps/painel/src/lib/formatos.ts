/** Formatos pt-BR: dinheiro (centavos no contrato), números e datas. */

const formatoReais = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const formatoNumero = new Intl.NumberFormat('pt-BR');
const formatoDataHora = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'America/Sao_Paulo',
});

export function formatarReais(centavos: number): string {
  return formatoReais.format(centavos / 100);
}

export function formatarNumero(valor: number): string {
  return formatoNumero.format(valor);
}

export function formatarDataHora(iso: string): string {
  return formatoDataHora.format(new Date(iso));
}

/**
 * Converte o que o lojista digitou em centavos: "129,90", "129", "1.299,90", "R$ 129,90" e
 * "129.90". Vazio vira `null`; texto inválido vira `NaN` (o schema do contrato recusa).
 */
export function textoParaCentavos(texto: string): number | null {
  const limpo = texto.replace(/R\$|\s/g, '');
  if (limpo === '') return null;
  let inteiro: string;
  let decimal: string;
  const comVirgula = /^(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?$/.exec(limpo);
  const comPonto = /^(\d+)\.(\d{1,2})$/.exec(limpo);
  if (comVirgula) {
    inteiro = comVirgula[1]!.replace(/\./g, '');
    decimal = comVirgula[2] ?? '';
  } else if (comPonto) {
    inteiro = comPonto[1]!;
    decimal = comPonto[2]!;
  } else {
    return Number.NaN;
  }
  return Number(inteiro) * 100 + Number(decimal.padEnd(2, '0'));
}

/** Centavos no formato de edição ("129,90"), sem símbolo nem separador de milhar. */
export function centavosParaTexto(centavos: number | null | undefined): string {
  if (centavos === null || centavos === undefined || Number.isNaN(centavos)) return '';
  const reais = Math.trunc(centavos / 100);
  const resto = Math.abs(centavos % 100);
  return `${reais},${String(resto).padStart(2, '0')}`;
}

/** Valor de `<input>` numérico: vazio vira `null`; o schema confere se é inteiro. */
export function inteiroOuNulo(valor: unknown): number | null {
  if (valor === null || valor === undefined) return null;
  if (typeof valor === 'number') return valor;
  const texto = (typeof valor === 'string' ? valor : '').trim();
  if (texto === '') return null;
  return /^-?\d+([.,]\d+)?$/.test(texto) ? Number(texto.replace(',', '.')) : Number.NaN;
}

/** Igual a `inteiroOuNulo`, mas vazio vira `undefined` (o schema aplica o padrão). */
export function inteiroOuIndefinido(valor: unknown): number | undefined {
  return inteiroOuNulo(valor) ?? undefined;
}

/** Texto opcional: vazio vira `null` (limpa o campo na API). */
export function textoOuNulo(valor: unknown): string | null {
  if (valor === null || valor === undefined) return null;
  const texto = typeof valor === 'string' ? valor : '';
  return texto.trim() === '' ? null : texto;
}

/** Texto opcional: vazio vira `undefined` (não envia). */
export function textoOuIndefinido(valor: unknown): string | undefined {
  return textoOuNulo(valor) ?? undefined;
}

/** Telefone em dígitos (contrato) para leitura: "(11) 98765-4321" ou "(11) 3456-7890". */
export function formatarTelefone(digitos: string): string {
  const partes = /^(\d{2})(\d{4,5})(\d{4})$/.exec(digitos);
  return partes ? `(${partes[1]}) ${partes[2]}-${partes[3]}` : digitos;
}

/** CEP em dígitos (contrato) para leitura: "01310-100". */
export function formatarCep(digitos: string): string {
  return /^\d{8}$/.test(digitos) ? `${digitos.slice(0, 5)}-${digitos.slice(5)}` : digitos;
}
