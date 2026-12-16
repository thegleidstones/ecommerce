import { sql } from 'drizzle-orm';
import { boolean, check, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { marcasDeTempo } from './colunas.js';

/** Equipe da plataforma (painel Master). Global; só o papel "plataforma" acessa. */
export const usuariosEquipe = pgTable(
  'usuarios_equipe',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    nome: text('nome').notNull(),
    email: text('email').notNull(),
    papel: text('papel', {
      enum: ['administrador', 'suporte', 'financeiro', 'somente_leitura'],
    }).notNull(),
    ativo: boolean('ativo').notNull().default(true),
    ...marcasDeTempo,
  },
  (t) => [
    uniqueIndex('usuarios_equipe_email_key').on(t.email),
    check('usuarios_equipe_email_minusculo', sql`${t.email} = lower(${t.email})`),
    check(
      'usuarios_equipe_papel_valido',
      sql`${t.papel} in ('administrador', 'suporte', 'financeiro', 'somente_leitura')`,
    ),
  ],
);
