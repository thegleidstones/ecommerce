import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { marcasDeTempo } from './colunas.js';
import { tenants } from './tenants.js';
import { usuariosLojista } from './usuarios-lojista.js';

/** Vínculo de um usuário lojista com uma loja, com o papel dele nela. Dado de loja (RLS). */
export const membrosLoja = pgTable(
  'membros_loja',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    usuarioId: uuid('usuario_id')
      .notNull()
      .references(() => usuariosLojista.id),
    papel: text('papel', { enum: ['dono', 'gerente', 'operador', 'somente_leitura'] }).notNull(),
    ...marcasDeTempo,
  },
  (t) => [
    uniqueIndex('membros_loja_tenant_usuario_key').on(t.tenantId, t.usuarioId),
    index('membros_loja_usuario_idx').on(t.usuarioId),
    check(
      'membros_loja_papel_valido',
      sql`${t.papel} in ('dono', 'gerente', 'operador', 'somente_leitura')`,
    ),
  ],
);
