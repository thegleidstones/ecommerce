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
  /**
   * IP do cliente quando ele não é a conexão: a vitrine chama a API pelo servidor da loja e
   * repassa o IP em cabeçalho assinado. Sem ele, vale o IP da requisição.
   */
  ip?: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    principal?: Principal;
    acesso?: Acesso;
  }
}
