import { Inject, Injectable } from '@nestjs/common';
import type pg from 'pg';
import { POOL_PLATAFORMA } from '../banco/pool-plataforma.js';
import { executarTransacao, type Transacao } from '../banco/transacao.js';

/** Transação do papel "plataforma", para as funções que a recebem de quem chama. */
export type TransacaoPlataforma = Transacao;

/**
 * Acesso ao banco pelo papel "plataforma", só para o módulo Master.
 * - transacaoGlobal: tenants, tabelas da equipe e auditoria_plataforma (sem loja definida).
 * - transacaoNaLoja: tabelas de loja; o RLS restringe à loja escolhida, como para o "app".
 */
@Injectable()
export class BancoPlataforma {
  private readonly pool: pg.Pool;

  constructor(@Inject(POOL_PLATAFORMA) pool: pg.Pool | null) {
    if (!pool) {
      throw new Error('PLATAFORMA_DATABASE_URL não configurada: o módulo Master não pode subir.');
    }
    this.pool = pool;
  }

  transacaoGlobal<T>(fn: (tx: Transacao) => Promise<T>): Promise<T> {
    return executarTransacao(this.pool, null, fn);
  }

  transacaoNaLoja<T>(tenantId: string, fn: (tx: Transacao) => Promise<T>): Promise<T> {
    return executarTransacao(this.pool, tenantId, fn);
  }
}
