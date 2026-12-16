import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable } from '@nestjs/common';
import type { PapelEquipe, PapelLojista } from '@ecommerce/contratos';

export type Ator =
  | { tipo: 'equipe'; id: string; papel: PapelEquipe }
  | { tipo: 'lojista'; id: string; papel: PapelLojista }
  | { tipo: 'sistema'; id: null }
  /** Cliente anônimo da vitrine (rotas /vitrine). Nunca tem permissão de painel. */
  | { tipo: 'visitante'; id: null };

/**
 * Contexto de uma requisição ou de um job. Imutável: a loja é definida uma única vez,
 * quando o contexto é aberto (depois dos guards), e não pode ser trocada no meio do caminho.
 */
export interface DadosContexto {
  readonly requestId: string | null;
  readonly tenantId: string | null;
  readonly ator: Ator | null;
  readonly ip: string | null;
}

/** Único armazenamento do processo. Também lido pelo logger (mixin do pino). */
export const armazenamentoContexto = new AsyncLocalStorage<DadosContexto>();

export class SemLojaNoContextoError extends Error {
  constructor() {
    super('Operação de loja fora de um contexto com loja definida.');
    this.name = 'SemLojaNoContextoError';
  }
}

@Injectable()
export class ContextoRequisicao {
  /** Executa `fn` dentro de um contexto novo (sempre run, nunca enterWith). */
  executar<T>(dados: DadosContexto, fn: () => T): T {
    return armazenamentoContexto.run(Object.freeze({ ...dados }), fn);
  }

  atual(): DadosContexto | undefined {
    return armazenamentoContexto.getStore();
  }

  /** A loja do contexto; lança erro se não houver (nenhuma consulta de loja sem loja). */
  tenantIdObrigatorio(): string {
    const tenantId = armazenamentoContexto.getStore()?.tenantId;
    if (!tenantId) throw new SemLojaNoContextoError();
    return tenantId;
  }
}
