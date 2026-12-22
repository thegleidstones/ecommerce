import { type ClienteApi, criarClienteApi, ErroApi } from '@ecommerce/ui/painel';

export { type ClienteApi, ErroApi, mensagemDeErro } from '@ecommerce/ui/painel';

/**
 * Cliente do Master: URL da API fixada no build; 401 leva à tela de entrada. Sem `lerLoja` de
 * propósito: a equipe não tem loja escolhida, e o cabeçalho `x-loja` nunca é enviado.
 */
export const api: ClienteApi = criarClienteApi({
  baseUrl: process.env.NEXT_PUBLIC_API_URL,
  aoNaoAutenticado: () => irParaEntrar(),
});

/**
 * Erro de `GET /master/auth/sessao` que leva à entrada. O 403 é da conta desativada, bloqueada ou com o
 * segundo fator refeito cuja sessão ainda esteja no Redis (decisão 0011).
 */
export function sessaoNaoVale(erro: unknown): boolean {
  return erro instanceof ErroApi && (erro.status === 401 || erro.status === 403);
}

/**
 * Recarrega a página de propósito: sem sessão, nada das lojas pode ficar em memória. `consulta`: aviso
 * a mostrar lá (ver AVISOS_DE_SENHA).
 */
export function irParaEntrar(consulta = ''): void {
  if (typeof window === 'undefined' || window.location.pathname === '/entrar') return;
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.href = `/entrar${consulta}`;
}
