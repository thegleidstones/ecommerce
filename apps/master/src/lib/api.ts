import { type ClienteApi, criarClienteApi } from '@ecommerce/ui/painel';

export { type ClienteApi, ErroApi, mensagemDeErro } from '@ecommerce/ui/painel';

/**
 * Cliente do Master: URL da API fixada no build; 401 leva à tela de entrada. Sem `lerLoja` de
 * propósito: a equipe não tem loja escolhida, e o cabeçalho `x-loja` nunca é enviado.
 */
export const api: ClienteApi = criarClienteApi({
  baseUrl: process.env.NEXT_PUBLIC_API_URL,
  aoNaoAutenticado: irParaEntrar,
});

/** Recarrega a página de propósito: sem sessão, nada das lojas pode ficar em memória. */
export function irParaEntrar(): void {
  if (typeof window === 'undefined' || window.location.pathname === '/entrar') return;
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.href = '/entrar';
}
