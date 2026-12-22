import { sql } from 'drizzle-orm';
import { check, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { marcasDeTempo } from './colunas.js';
import { tenants } from './tenants.js';

/**
 * Contato público da loja (etapa 6, fatia 2b; decisão 0010), uma linha por loja: e-mail nulo, ou
 * sem linha, é sem contato. Fora de `tenants`, que o papel app só lê. Só o papel app, com RLS
 * forçado; sem DELETE; UPDATE só do e-mail (migração 0031).
 */
export const contatoLoja = pgTable(
  'contato_loja',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references(() => tenants.id),
    email: text('email'),
    ...marcasDeTempo,
  },
  (t) => [
    // O formato é do contrato; aqui, só o que não pode entrar num cabeçalho de e-mail.
    check(
      'contato_loja_email_valido',
      sql`char_length(${t.email}) between 3 and 254 and ${t.email} !~ '[[:space:][:cntrl:]]'
        and position('@' in ${t.email}) > 1`,
    ),
  ],
);
