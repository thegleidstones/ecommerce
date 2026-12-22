import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable } from '@nestjs/common';
import {
  lojistaPode,
  type PapelEquipe,
  type PapelLojista,
  type PermissaoLojista,
  PERMISSOES_ACESSO_ASSISTIDO,
} from '@ecommerce/contratos';

export type Ator =
  /** `acessoAssistidoId`: só dentro do painel de uma loja, conferido pelo GuardLojista. */
  | { tipo: 'equipe'; id: string; papel: PapelEquipe; acessoAssistidoId?: string }
  | { tipo: 'lojista'; id: string; papel: PapelLojista }
  | { tipo: 'sistema'; id: null }
  /** Cliente anônimo da vitrine (rotas /vitrine). Nunca tem permissão de painel. */
  | { tipo: 'visitante'; id: null };

/** Se quem age pode isto no painel da loja: o lojista pelo papel, a equipe só no acesso assistido. */
export function atorPode(ator: Ator | null | undefined, permissao: PermissaoLojista): boolean {
  if (ator?.tipo === 'lojista') return lojistaPode(ator.papel, permissao);
  return (
    ator?.tipo === 'equipe' &&
    ator.acessoAssistidoId !== undefined &&
    PERMISSOES_ACESSO_ASSISTIDO.includes(permissao)
  );
}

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
