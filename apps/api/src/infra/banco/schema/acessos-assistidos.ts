import { sql } from 'drizzle-orm';
import { check, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './tenants.js';
import { usuariosEquipe } from './usuarios-equipe.js';

const momento = (nome: string) => timestamp(nome, { withTimezone: true, mode: 'date' });

/**
 * Acessos da equipe ao painel de uma loja (etapa 7, fatia 5a; decisão 0011). Só o papel "plataforma",
 * com a loja definida, e só `encerrado_em` muda. No máximo um aberto por pessoa e loja.
 */
export const acessosAssistidos = pgTable(
  'acessos_assistidos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    usuarioId: uuid('usuario_id')
      .notNull()
      .references(() => usuariosEquipe.id),
    motivo: text('motivo', {
      enum: ['chamado', 'configuracao', 'investigacao', 'pedido_lojista', 'outro'],
    }).notNull(),
    chamado: text('chamado'),
    criadoEm: momento('criado_em').notNull().defaultNow(),
    expiraEm: momento('expira_em').notNull(),
    encerradoEm: momento('encerrado_em'),
  },
  (t) => [
    uniqueIndex('acessos_assistidos_aberto_key')
      .on(t.tenantId, t.usuarioId)
      .where(sql`${t.encerradoEm} is null`),
    check(
      'acessos_assistidos_motivo_valido',
      sql`${t.motivo} in ('chamado', 'configuracao', 'investigacao', 'pedido_lojista', 'outro')`,
    ),
  ],
);
