/** Chave do `sessionStorage` com a página a abrir depois de entrar (etapa 6, fatia 4c). */
export const CHAVE_DESTINO = 'painel.destino';

const PADRAO = '/produtos';

/** Guarda o caminho (com a consulta) a abrir depois de entrar; `null` limpa. */
export function guardarDestino(caminho: string | null): void {
  if (typeof sessionStorage === 'undefined') return;
  if (caminho) sessionStorage.setItem(CHAVE_DESTINO, caminho);
  else sessionStorage.removeItem(CHAVE_DESTINO);
}

/** O caminho guardado, ou os produtos. Só páginas deste painel: `//outro.site` sairia dele. */
export function lerDestino(): string {
  if (typeof sessionStorage === 'undefined') return PADRAO;
  const caminho = sessionStorage.getItem(CHAVE_DESTINO) ?? '';
  return /^\/(?![/\\\s])/.test(caminho) ? caminho : PADRAO;
}

/**
 * A loja do `?loja=` de um link de e-mail, só se a pessoa tiver acesso a ela. Senão, o parâmetro é
 * ignorado.
 */
export function lojaDoLink<L extends { id: string }>(
  caminho: string,
  lojas: readonly L[],
): L | undefined {
  const id = new URL(caminho, 'http://painel').searchParams.get('loja')?.toLowerCase();
  return lojas.find((loja) => loja.id === id);
}
