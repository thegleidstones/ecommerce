import type pg from 'pg';
import { integracoesLoja } from '../schema/index.js';
import { executarTransacao } from '../transacao.js';
import { SEMENTE } from './dados.js';

/**
 * Pagamento e frete falsos conectados, testados e ativos nas lojas de exemplo (decisões 0008 e
 * 0009), pelo papel "app" (RLS). Sem credencial. Idempotente: não mexe numa integração que o lojista já alterou. A Aurora
 * aceita Pix e cartão (etapa 5, fatia 4a); a Brisa, só Pix (o padrão).
 */
export async function semearIntegracoes(poolApp: pg.Pool): Promise<void> {
  for (const loja of Object.values(SEMENTE.lojas)) {
    await executarTransacao(poolApp, loja.id, (tx) =>
      tx
        .insert(integracoesLoja)
        .values(
          (['pagamento', 'frete'] as const).map((categoria) => ({
            tenantId: loja.id,
            categoria,
            provedor: 'falso',
            ambiente: 'sandbox',
            metodos:
              categoria === 'pagamento' && loja.id === SEMENTE.lojas.aurora.id
                ? ['pix', 'cartao']
                : ['pix'],
            ativa: true,
            statusConexao: 'ok',
            testadaEm: new Date(),
          })),
        )
        .onConflictDoNothing(),
    );
  }
}
