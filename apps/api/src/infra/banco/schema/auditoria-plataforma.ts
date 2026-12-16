import { sql } from 'drizzle-orm';
import { check, index, inet, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

/**
 * Ações da equipe que não pertencem a uma loja (consultas e buscas no Master, negações de acesso).
 * Só o papel "plataforma" acessa, com INSERT e SELECT.
 */
export const auditoriaPlataforma = pgTable(
  'auditoria_plataforma',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    atorTipo: text('ator_tipo', { enum: ['equipe', 'lojista', 'sistema'] }).notNull(),
    atorId: uuid('ator_id'),
    acao: text('acao').notNull(),
    alvo: text('alvo'),
    dados: jsonb('dados').$type<Record<string, unknown>>().notNull().default({}),
    requestId: text('request_id'),
    ip: inet('ip'),
    criadoEm: timestamp('criado_em', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [
    index('auditoria_plataforma_criado_idx').on(t.criadoEm.desc()),
    check(
      'auditoria_plataforma_ator_valido',
      sql`${t.atorTipo} in ('equipe', 'lojista', 'sistema')`,
    ),
  ],
);
