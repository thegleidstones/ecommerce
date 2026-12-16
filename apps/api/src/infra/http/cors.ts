import type { Configuracao } from '../../config/configuracao.js';

/** Métodos usados pelos painéis. O padrão do @fastify/cors libera só GET, HEAD e POST. */
export const METODOS_CORS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

/** CORS da API: só as origens configuradas, com cookies. */
export function opcoesCors(configuracao: Pick<Configuracao, 'CORS_ORIGINS'>): {
  origin: string[];
  credentials: true;
  methods: string[];
} {
  return { origin: configuracao.CORS_ORIGINS, credentials: true, methods: [...METODOS_CORS] };
}
