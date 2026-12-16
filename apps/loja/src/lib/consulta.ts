export type Consulta = Record<string, string | number | undefined>;

/**
 * Query com encodeURIComponent (espaço vira %20), na ordem recebida. A loja assina o caminho
 * exatamente como o envia.
 */
export function montarConsulta(consulta: Consulta | undefined): string {
  if (!consulta) return '';
  const partes = Object.entries(consulta)
    .filter((par): par is [string, string | number] => par[1] !== undefined)
    .map(([nome, valor]) => `${encodeURIComponent(nome)}=${encodeURIComponent(String(valor))}`);
  return partes.length > 0 ? `?${partes.join('&')}` : '';
}
