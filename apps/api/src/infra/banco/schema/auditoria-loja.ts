import { sql } from 'drizzle-orm';
import {
  check,
  index,
  inet,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { tenants } from './tenants.js';

/**
 * Histórico de uma loja (ações do lojista, da equipe e do sistema). Só INSERT e SELECT.
 * Particionada por mês em criado_em (a migração cria as partições); por isso a chave é (id, criado_em).
 * `dados` guarda só nomes de campos e ids, nunca dado pessoal.
 */
export const auditoriaLoja = pgTable(
  'auditoria_loja',
  {
    id: uuid('id').notNull().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    atorTipo: text('ator_tipo', { enum: ['lojista', 'equipe', 'sistema'] }).notNull(),
    atorId: uuid('ator_id'),
    acao: text('acao').notNull(),
    alvo: text('alvo'),
    dados: jsonb('dados').$type<Record<string, unknown>>().notNull().default({}),
    requestId: text('request_id'),
    ip: inet('ip'),
    criadoEm: timestamp('criado_em', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'auditoria_loja_pkey', columns: [t.id, t.criadoEm] }),
    index('auditoria_loja_tenant_idx').on(t.tenantId, t.criadoEm.desc()),
    check('auditoria_loja_ator_valido', sql`${t.atorTipo} in ('lojista', 'equipe', 'sistema')`),
  ],
);
