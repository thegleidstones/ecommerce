import { type ClienteApi, criarClienteApi } from '@ecommerce/ui/painel';
import { guardarDestino } from './destino';

export {
  type ClienteApi,
  criarClienteApi,
  ErroApi,
  mensagemDeErro,
  type MetodoHttp,
  montarConsulta,
  type OpcoesRequisicao,
  type ProblemaCampo,
  type ValorConsulta,
} from '@ecommerce/ui/painel';

/** Chave do `sessionStorage` com o id da loja escolhida (enviado no cabeçalho `x-loja`). */
export const CHAVE_LOJA = 'painel.loja';

export function lerLojaEscolhida(): string | null {
  if (typeof sessionStorage === 'undefined') return null;
  return sessionStorage.getItem(CHAVE_LOJA);
}

export function guardarLojaEscolhida(lojaId: string | null): void {
  if (typeof sessionStorage === 'undefined') return;
  if (lojaId) sessionStorage.setItem(CHAVE_LOJA, lojaId);
  else sessionStorage.removeItem(CHAVE_LOJA);
}

/** Cliente do painel: URL da API fixada no build; 401 leva à tela de entrada. */
export const api: ClienteApi = criarClienteApi({
  baseUrl: process.env.NEXT_PUBLIC_API_URL,
  lerLoja: lerLojaEscolhida,
  aoNaoAutenticado: pedirEntrada,
});

/**
 * Cliente preso a uma loja: chamadas encadeadas (salvar e publicar, envio de vários arquivos) que
 * continuam depois de "Trocar loja" vão para a loja em que começaram, nunca para a escolhida depois.
 */
export function clienteDaLoja(lojaId: string): ClienteApi {
  return criarClienteApi({
    baseUrl: process.env.NEXT_PUBLIC_API_URL,
    lerLoja: () => lojaId,
    aoNaoAutenticado: pedirEntrada,
  });
}

/** A pessoa pediu para sair: um 401 de outra chamada em andamento não guarda a página. */
let saindo = false;

/** Esquece a loja e a página a que voltar. Vale até a página recarregar em /entrar. */
export function iniciarSaida(): void {
  saindo = true;
  guardarLojaEscolhida(null);
  guardarDestino(null);
}

/**
 * Vai para /entrar recarregando a página de propósito: ao sair, trocar de loja ou perder a
 * sessão, nada da loja anterior pode ficar em memória (estado do React, formulários).
 * `consulta`: aviso a mostrar lá (ex.: `?senha=criada`). Quem entrar depois começa nos produtos.
 */
export function irParaEntrar(consulta = ''): void {
  if (typeof window === 'undefined') return;
  iniciarSaida();
  abrirEntrar(consulta);
}

/**
 * Sem sessão ou sem loja escolhida: vai para /entrar e, depois, volta à página atual (o link de um
 * e-mail, por exemplo). O fragmento fica de fora: é onde vão os tokens.
 */
export function pedirEntrada(): void {
  if (saindo || typeof window === 'undefined' || window.location.pathname === '/entrar') return;
  guardarDestino(window.location.pathname + window.location.search);
  abrirEntrar();
}

function abrirEntrar(consulta = ''): void {
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.href = `/entrar${consulta}`;
}
