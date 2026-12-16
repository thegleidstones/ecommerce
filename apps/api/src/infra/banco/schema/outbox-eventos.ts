import { index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { tenants } from './tenants.js';

/**
 * Outbox (seção 9): o evento é gravado na mesma transação do dado. O publicador (papel "sistema")
 * lê os pendentes com FOR UPDATE SKIP LOCKED e só altera publicado_em.
 */
export const outboxEventos = pgTable(
  'outbox_eventos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    tipo: text('tipo').notNull(),
    agregadoId: uuid('agregado_id').notNull(),
    dados: jsonb('dados').$type<Record<string, unknown>>().notNull(),
    chaveIdempotencia: text('chave_idempotencia').notNull(),
    criadoEm: timestamp('criado_em', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    publicadoEm: timestamp('publicado_em', { withTimezone: true, mode: 'date' }),
  },
  (t) => [
    uniqueIndex('outbox_eventos_tenant_chave_key').on(t.tenantId, t.chaveIdempotencia),
    index('outbox_pendentes_idx')
      .on(t.criadoEm)
      .where(sql`${t.publicadoEm} is null`),
  ],
);
