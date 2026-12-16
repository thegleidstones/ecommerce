import { sql } from 'drizzle-orm';
import { check, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { marcasDeTempo } from './colunas.js';

/**
 * Identidade global de quem trabalha em lojas (um login para várias lojas).
 * O papel "app" não acessa esta tabela: usa as funções lojista_por_email e lojas_do_usuario.
 */
export const usuariosLojista = pgTable(
  'usuarios_lojista',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    nome: text('nome').notNull(),
    email: text('email').notNull(),
    ...marcasDeTempo,
  },
  (t) => [
    uniqueIndex('usuarios_lojista_email_key').on(t.email),
    check('usuarios_lojista_email_minusculo', sql`${t.email} = lower(${t.email})`),
  ],
);
