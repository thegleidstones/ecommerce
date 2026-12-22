/** Números e datas em pt-BR, comuns aos painéis. */

const formatoNumero = new Intl.NumberFormat('pt-BR');
const formatoDataHora = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'America/Sao_Paulo',
});

export function formatarNumero(valor: number): string {
  return formatoNumero.format(valor);
}

export function formatarDataHora(iso: string): string {
  return formatoDataHora.format(new Date(iso));
}
