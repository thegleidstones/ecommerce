import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import * as schema from './schema/index.js';

export type Transacao = NodePgDatabase<typeof schema>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class TenantInvalidoError extends Error {
  constructor() {
    super('Identificador de loja inválido.');
    this.name = 'TenantInvalidoError';
  }
}

/**
 * Abre uma transação no pool e, se houver loja, define `app.tenant_id` só para ela
 * (set_config com is_local = true, equivalente a SET LOCAL: some no COMMIT ou ROLLBACK, mesmo com pooler).
 * Em caso de erro a conexão é descartada (release(erro)), para nunca voltar ao pool num estado duvidoso.
 */
export async function executarTransacao<T>(
  pool: pg.Pool,
  tenantId: string | null,
  fn: (tx: Transacao) => Promise<T>,
): Promise<T> {
  if (tenantId !== null && !UUID.test(tenantId)) throw new TenantInvalidoError();
  const cliente = await pool.connect();
  let falha: Error | undefined;
  try {
    await cliente.query('BEGIN');
    if (tenantId !== null) {
      await cliente.query("select set_config('app.tenant_id', $1, true)", [tenantId]);
    }
    const resultado = await fn(drizzle({ client: cliente, schema }));
    await cliente.query('COMMIT');
    return resultado;
  } catch (erro) {
    falha = erro instanceof Error ? erro : new Error('falha na transação');
    await cliente.query('ROLLBACK').catch(() => undefined);
    throw erro;
  } finally {
    cliente.release(falha);
  }
}
