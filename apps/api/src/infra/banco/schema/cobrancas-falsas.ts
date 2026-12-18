import { sql } from 'drizzle-orm';
import { check, integer, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { marcasDeTempo } from './colunas.js';
import { tenants } from './tenants.js';

/**
 * Estado do provedor de pagamento falso (fatia 4a; docs/integracoes/pagamento-falso.md). Fica numa
 * tabela, e não na memória, porque a API e o worker rodam em réplicas. Só o papel app, com RLS da
 * loja; UPDATE só em status e pago_em (migração 0016).
 */
export const cobrancasFalsas = pgTable(
  'cobrancas_falsas',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    /** Id que o "provedor" devolve (falso_<uuid>). */
    idExterno: text('id_externo').notNull(),
    /** Chave que o chamador manda: a mesma chave devolve a mesma cobrança. */
    chaveIdempotencia: uuid('chave_idempotencia').notNull(),
    valorCentavos: integer('valor_centavos').notNull(),
    status: text('status').notNull().default('pendente'),
    pixCopiaCola: text('pix_copia_cola').notNull(),
    pagoEm: timestamp('pago_em', { withTimezone: true, mode: 'date' }),
    ...marcasDeTempo,
  },
  (t) => [
    unique('cobrancas_falsas_tenant_chave_key').on(t.tenantId, t.chaveIdempotencia),
    unique('cobrancas_falsas_tenant_externo_key').on(t.tenantId, t.idExterno),
    check('cobrancas_falsas_valor', sql`${t.valorCentavos} > 0`),
    check(
      'cobrancas_falsas_status_valido',
      sql`${t.status} in ('pendente', 'pago', 'cancelado', 'estornado')`,
    ),
    // Estornada (fatia 5a) foi paga antes: guarda a data do pagamento.
    check(
      'cobrancas_falsas_pago',
      sql`(${t.status} in ('pago', 'estornado')) = (${t.pagoEm} is not null)`,
    ),
  ],
);
