import pg from 'pg';
import { inject } from 'vitest';
import { naLoja } from './banco.js';

/**
 * Muda datas que nenhum papel da aplicação altera (link vencido, troca antiga). O dono da tabela
 * também está sob RLS forçado: a exceção vale só dentro desta transação.
 */
export async function mudarComoDono(
  tabela: 'redefinicoes_senha' | 'credenciais_lojista' | 'links_acesso_equipe',
  sql: string,
  parametros: unknown[],
): Promise<void> {
  const pool = new pg.Pool({ connectionString: inject('bancoE2E').urlMigrador, max: 1 });
  try {
    await naLoja(pool, null, async (c) => {
      await c.query(`alter table ${tabela} no force row level security`);
      await c.query(`alter table ${tabela} disable trigger user`);
      const { rowCount } = await c.query(sql, parametros);
      if (!rowCount) throw new Error('nenhuma linha mudou');
      await c.query(`alter table ${tabela} enable trigger user`);
      await c.query(`alter table ${tabela} force row level security`);
    });
  } finally {
    await pool.end();
  }
}

/** Eventos de senha da loja, do mais antigo ao mais novo. */
export const eventosDeSenha = (pool: pg.Pool, loja: string, tipo: string) =>
  naLoja(
    pool,
    loja,
    async (c) =>
      (
        await c.query<{ id: string; tipo: string; agregado_id: string; dados: object }>(
          'select id, tipo, agregado_id, dados from outbox_eventos where tipo = $1 order by criado_em',
          [tipo],
        )
      ).rows,
  );
