import { Inject, Injectable } from '@nestjs/common';
import type pg from 'pg';
import { ContextoRequisicao } from '../contexto/contexto.js';
import { POOL_PG } from './pool-app.js';
import { executarTransacao, type Transacao } from './transacao.js';

/** Tipo da transação de loja, para funções que recebem a `tx` aberta por BancoLoja.transacao. */
export type { Transacao };

/**
 * Única forma de consultar dados de loja pela API e pelo worker: papel "app" (sem BYPASSRLS) e a loja
 * do contexto da requisição ou do job. Sem loja no contexto, lança erro antes de tocar no banco.
 */
@Injectable()
export class BancoLoja {
  constructor(
    @Inject(POOL_PG) private readonly pool: pg.Pool,
    private readonly contexto: ContextoRequisicao,
  ) {}

  transacao<T>(fn: (tx: Transacao) => Promise<T>): Promise<T> {
    return executarTransacao(this.pool, this.contexto.tenantIdObrigatorio(), fn);
  }
}
