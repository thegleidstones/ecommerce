import { sql } from 'drizzle-orm';
import { check, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { marcasDeTempo } from './colunas.js';

/**
 * Lojas (tenants). Não tem tenant_id: a própria linha é a loja.
 * RLS: o papel "app" só lê a linha da loja da transação; "plataforma" (Master) vê todas.
 */
export const tenants = pgTable(
  'tenants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    nome: text('nome').notNull(),
    subdominio: text('subdominio').notNull(),
    /** CPF ou CNPJ, só dígitos. */
    documento: text('documento').notNull(),
    status: text('status', { enum: ['pendente', 'ativa', 'suspensa'] })
      .notNull()
      .default('pendente'),
    /** "Banco da loja" (seção 5): seguro para isolar clientes grandes no futuro. */
    banco: text('banco').notNull().default('principal'),
    ativadaEm: timestamp('ativada_em', { withTimezone: true, mode: 'date' }),
    suspensaEm: timestamp('suspensa_em', { withTimezone: true, mode: 'date' }),
    /** Só para a equipe: nenhuma rota do painel do lojista ou da vitrine o devolve. */
    motivoSuspensao: text('motivo_suspensao', {
      enum: ['falta_pagamento', 'violacao_termos', 'suspeita_fraude', 'pedido_lojista', 'outro'],
    }),
    ...marcasDeTempo,
  },
  (t) => [
    uniqueIndex('tenants_subdominio_key').on(t.subdominio),
    check(
      'tenants_subdominio_formato',
      sql`${t.subdominio} ~ '^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$'`,
    ),
    check('tenants_documento_formato', sql`${t.documento} ~ '^([0-9]{11}|[0-9]{14})$'`),
    check('tenants_status_valido', sql`${t.status} in ('pendente', 'ativa', 'suspensa')`),
    check(
      'tenants_motivo_suspensao_valido',
      sql`${t.motivoSuspensao} in ('falta_pagamento', 'violacao_termos', 'suspeita_fraude', 'pedido_lojista', 'outro')`,
    ),
    // As duas preenchidas com a loja suspensa e nulas nos outros status.
    check(
      'tenants_suspensao_coerente',
      sql`(${t.status} = 'suspensa') = (${t.suspensaEm} is not null) and (${t.status} = 'suspensa') = (${t.motivoSuspensao} is not null)`,
    ),
    check('tenants_nome_tamanho', sql`char_length(${t.nome}) between 2 and 120`),
  ],
);
