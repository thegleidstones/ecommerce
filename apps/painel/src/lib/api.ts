import { type PendenciaPublicacao, publicacaoRecusadaRespostaSchema } from '@ecommerce/contratos';
import { z } from 'zod';
import { guardarDestino } from './destino';

/** Chave do `sessionStorage` com o id da loja escolhida (enviado no cabeçalho `x-loja`). */
export const CHAVE_LOJA = 'painel.loja';

export type MetodoHttp = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export type ValorConsulta = string | number | boolean | null | undefined;

export interface OpcoesRequisicao {
  metodo?: MetodoHttp;
  corpo?: unknown;
  consulta?: Record<string, ValorConsulta>;
  sinal?: AbortSignal;
  /** 401 não redireciona para /entrar (a própria tela de login trata). */
  semRedirecionar?: boolean;
}

/** Problema de validação devolvido pela API no 400 (`ValidacaoZod`). */
export interface ProblemaCampo {
  campo: string;
  mensagem: string;
}

const corpoComMensagemSchema = z.object({ mensagem: z.string() });
const corpoNestSchema = z.object({ message: z.union([z.string(), z.array(z.string())]) });
const corpoProblemasSchema = z.object({
  problemas: z.array(z.object({ campo: z.string(), mensagem: z.string() })),
});

const MENSAGENS_POR_STATUS: Record<number, string> = {
  400: 'Dados inválidos.',
  401: 'Sua sessão terminou. Entre de novo.',
  403: 'Você não tem permissão para esta ação.',
  404: 'Não encontrado.',
  409: 'Conflito com uma alteração recente. Recarregue e tente de novo.',
  422: 'Não foi possível concluir.',
  429: 'Muitas tentativas. Aguarde um pouco.',
  503: 'Serviço indisponível no momento.',
};

const MENSAGENS_PADRAO_NEST = new Set([
  'Bad Request',
  'Unauthorized',
  'Forbidden',
  'Not Found',
  'Conflict',
  'Unprocessable Entity',
  'Too Many Requests',
  'Internal Server Error',
  'Internal server error',
  'Service Unavailable',
]);

/**
 * Erro de chamada à API. `tipo` separa falha de rede, resposta HTTP de erro e resposta fora do
 * contrato. O corpo vem como recebido; os atalhos (`pendencias`, `problemas`) já vêm validados.
 */
export class ErroApi extends Error {
  readonly tipo: 'http' | 'rede' | 'contrato';
  readonly status: number;
  readonly corpo: unknown;
  readonly pendencias: PendenciaPublicacao[] | undefined;
  readonly problemas: ProblemaCampo[];

  constructor(tipo: ErroApi['tipo'], status: number, corpo: unknown, mensagem?: string) {
    super(mensagem ?? mensagemDoCorpo(status, corpo));
    this.name = 'ErroApi';
    this.tipo = tipo;
    this.status = status;
    this.corpo = corpo;
    const publicacao = status === 422 ? publicacaoRecusadaRespostaSchema.safeParse(corpo) : null;
    this.pendencias = publicacao?.success ? publicacao.data.pendencias : undefined;
    const problemas = corpoProblemasSchema.safeParse(corpo);
    this.problemas = problemas.success ? problemas.data.problemas : [];
  }
}

function mensagemDoCorpo(status: number, corpo: unknown): string {
  const propria = corpoComMensagemSchema.safeParse(corpo);
  if (propria.success) return propria.data.mensagem;
  const nest = corpoNestSchema.safeParse(corpo);
  // As mensagens padrão do Nest ("Not Found") não servem ao lojista: só as que a API escreveu.
  if (
    nest.success &&
    typeof nest.data.message === 'string' &&
    !MENSAGENS_PADRAO_NEST.has(nest.data.message)
  ) {
    return nest.data.message;
  }
  return MENSAGENS_POR_STATUS[status] ?? `Erro inesperado (${status}).`;
}

export interface ConfiguracaoCliente {
  baseUrl: string | undefined;
  buscar?: typeof fetch;
  /** Id da loja escolhida, ou null (rotas de sessão não precisam). */
  lerLoja?: () => string | null;
  aoNaoAutenticado?: () => void;
}

export interface ClienteApi {
  /** Chamada com resposta: o corpo é validado pelo schema do contrato. */
  requisitar<S extends z.ZodType>(
    caminho: string,
    schema: S,
    opcoes?: OpcoesRequisicao,
  ): Promise<z.output<S>>;
  /** Chamada sem corpo de resposta útil (204). */
  executar(caminho: string, opcoes?: OpcoesRequisicao): Promise<void>;
}

export function montarConsulta(consulta: Record<string, ValorConsulta> | undefined): string {
  if (!consulta) return '';
  const parametros = new URLSearchParams();
  for (const [chave, valor] of Object.entries(consulta)) {
    if (valor === undefined || valor === null || valor === '') continue;
    parametros.set(chave, String(valor));
  }
  const texto = parametros.toString();
  return texto ? `?${texto}` : '';
}

async function lerCorpo(resposta: Response): Promise<unknown> {
  if (resposta.status === 204) return undefined;
  const texto = await resposta.text();
  if (!texto) return undefined;
  try {
    return JSON.parse(texto) as unknown;
  } catch {
    return texto;
  }
}

export function criarClienteApi(config: ConfiguracaoCliente): ClienteApi {
  const buscar = config.buscar ?? ((...args: Parameters<typeof fetch>) => fetch(...args));

  async function chamar(caminho: string, opcoes: OpcoesRequisicao = {}): Promise<Response> {
    if (!config.baseUrl) {
      throw new ErroApi('rede', 0, undefined, 'NEXT_PUBLIC_API_URL não definida.');
    }
    const cabecalhos: Record<string, string> = { accept: 'application/json' };
    const loja = config.lerLoja?.();
    if (loja) cabecalhos['x-loja'] = loja;
    const temCorpo = opcoes.corpo !== undefined;
    if (temCorpo) cabecalhos['content-type'] = 'application/json';

    let resposta: Response;
    try {
      resposta = await buscar(new URL(caminho + montarConsulta(opcoes.consulta), config.baseUrl), {
        method: opcoes.metodo ?? 'GET',
        credentials: 'include',
        cache: 'no-store',
        headers: cabecalhos,
        body: temCorpo ? JSON.stringify(opcoes.corpo) : undefined,
        signal: opcoes.sinal,
      });
    } catch (erro) {
      if (erro instanceof DOMException && erro.name === 'AbortError') throw erro;
      throw new ErroApi(
        'rede',
        0,
        undefined,
        'Não foi possível falar com a API. Verifique a conexão.',
      );
    }

    if (!resposta.ok) {
      const corpo = await lerCorpo(resposta);
      if (resposta.status === 401 && !opcoes.semRedirecionar) config.aoNaoAutenticado?.();
      throw new ErroApi('http', resposta.status, corpo);
    }
    return resposta;
  }

  return {
    async requisitar(caminho, schema, opcoes) {
      const resposta = await chamar(caminho, opcoes);
      const corpo = await lerCorpo(resposta);
      const validado = schema.safeParse(corpo);
      if (!validado.success) {
        throw new ErroApi('contrato', resposta.status, corpo, 'Resposta da API fora do contrato.');
      }
      return validado.data;
    },
    async executar(caminho, opcoes) {
      const resposta = await chamar(caminho, opcoes);
      await lerCorpo(resposta);
    },
  };
}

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

/** Mensagem para exibir a partir de qualquer erro. */
export function mensagemDeErro(erro: unknown): string {
  if (erro instanceof ErroApi) return erro.message;
  return 'Erro inesperado. Tente de novo.';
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
