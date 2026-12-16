import type { Ator } from '../contexto/contexto.js';

/** Quem o autenticador reconheceu. Papel e loja são resolvidos depois, pelos guards. */
export interface Principal {
  tipo: 'equipe' | 'lojista';
  id: string;
}

/** O que os guards conferiram: vira o contexto da requisição. */
export interface Acesso {
  ator: Ator;
  tenantId: string | null;
}

declare module 'fastify' {
  interface FastifyRequest {
    principal?: Principal;
    acesso?: Acesso;
  }
}
