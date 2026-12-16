import pg from 'pg';

/** Transação de teste com a loja definida (ou sem loja, com tenantId null). */
export async function naLoja<T>(
  pool: pg.Pool,
  tenantId: string | null,
  fn: (cliente: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const cliente = await pool.connect();
  try {
    await cliente.query('BEGIN');
    if (tenantId) await cliente.query("select set_config('app.tenant_id', $1, true)", [tenantId]);
    const resultado = await fn(cliente);
    await cliente.query('COMMIT');
    return resultado;
  } catch (erro) {
    await cliente.query('ROLLBACK').catch(() => undefined);
    throw erro;
  } finally {
    cliente.release();
  }
}

/** Código do erro do Postgres (ex.: 42501 = sem permissão ou RLS). */
export async function codigoDoErro(promessa: Promise<unknown>): Promise<string | undefined> {
  try {
    await promessa;
    return undefined;
  } catch (erro) {
    return (erro as { code?: string }).code ?? 'sem_codigo';
  }
}
