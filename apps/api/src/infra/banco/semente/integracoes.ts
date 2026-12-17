import type pg from 'pg';
import { integracoesLoja } from '../schema/index.js';
import { executarTransacao } from '../transacao.js';
import { SEMENTE } from './dados.js';

/**
 * Pagamento falso conectado, testado e ativo nas lojas de exemplo (decisão 0008), pelo papel "app"
 * (RLS). Sem credencial. Idempotente: não mexe numa integração que o lojista já alterou.
 */
export async function semearIntegracoes(poolApp: pg.Pool): Promise<void> {
  for (const loja of Object.values(SEMENTE.lojas)) {
    await executarTransacao(poolApp, loja.id, (tx) =>
      tx
        .insert(integracoesLoja)
        .values({
          tenantId: loja.id,
          categoria: 'pagamento',
          provedor: 'falso',
          ambiente: 'sandbox',
          ativa: true,
          statusConexao: 'ok',
          testadaEm: new Date(),
        })
        .onConflictDoNothing(),
    );
  }
}
