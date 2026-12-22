import type { FastifyRequest } from 'fastify';
import type { Configuracao } from '../../config/configuracao.js';

/** Métodos usados pelos painéis. O padrão do @fastify/cors libera só GET, HEAD e POST. */
export const METODOS_CORS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

type Origens = Pick<Configuracao, 'CORS_ORIGINS' | 'MASTER_ORIGINS'>;
type RequisicaoComRota = Pick<FastifyRequest, 'url'> & { routeOptions: { url?: string } };

/**
 * Origens aceitas pela rota: /master/* só as do Master, as outras só as do painel do lojista. Decide
 * pela rota que o Fastify encontrou, não pela URL: `/%6Daster/lojas` chega à mesma rota. Sem rota
 * própria (o preflight cai em `*`; 404), usa o caminho decodificado uma vez, como o roteador faz.
 */
export function origensDaRota(origens: Origens, requisicao: RequisicaoComRota): readonly string[] {
  const rota = requisicao.routeOptions.url;
  const caminho = rota && rota !== '*' ? rota : caminhoDecodificado(requisicao.url);
  if (caminho === null) return [];
  return caminho === '/master' || caminho.startsWith('/master/')
    ? origens.MASTER_ORIGINS
    : origens.CORS_ORIGINS;
}

function caminhoDecodificado(url: string): string | null {
  try {
    return decodeURIComponent(url.split(/[?#;]/, 1)[0]!);
  } catch {
    return null;
  }
}

interface OpcoesCors {
  origin: string[];
  credentials: true;
  methods: string[];
}

/** CORS da API, decidido a cada requisição: só as origens da rota, com cookies. */
export function opcoesCors(origens: Origens) {
  return (
    requisicao: RequisicaoComRota,
    responder: (erro: Error | null, opcoes: OpcoesCors) => void,
  ): void =>
    responder(null, {
      origin: [...origensDaRota(origens, requisicao)],
      credentials: true,
      methods: [...METODOS_CORS],
    });
}
