import type pg from 'pg';
import { naLoja } from './banco.js';

/** Frete falso conectado, testado e ativo na loja, como na semente: o checkout exige um frete ativo. */
export async function ligarFreteFalso(poolApp: pg.Pool, tenantId: string): Promise<void> {
  await naLoja(poolApp, tenantId, (c) =>
    c.query(
      `insert into integracoes_loja
         (tenant_id, categoria, provedor, ambiente, ativa, status_conexao, testada_em)
       values ($1, 'frete', 'falso', 'sandbox', true, 'ok', now())
       on conflict do nothing`,
      [tenantId],
    ),
  );
}
