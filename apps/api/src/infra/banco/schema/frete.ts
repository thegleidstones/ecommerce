import type { EnderecoEntrega } from '@ecommerce/contratos';
import { sql } from 'drizzle-orm';
import { check, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { marcasDeTempo } from './colunas.js';
import { tenants } from './tenants.js';

/**
 * Dados de envio da loja (etapa 5, fatia 8a; decisão 0009): remetente e frete de contingência, uma
 * linha por loja. Só o papel app, com RLS forçado; sem DELETE; UPDATE só por coluna (migração 0025).
 */
export const freteLoja = pgTable(
  'frete_loja',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references(() => tenants.id),
    remetenteNome: text('remetente_nome').notNull(),
    remetenteDocumento: text('remetente_documento').notNull(),
    remetenteTelefone: text('remetente_telefone').notNull(),
    remetenteEmail: text('remetente_email').notNull(),
    inscricaoEstadual: text('inscricao_estadual'),
    /** Validado pelo enderecoEntregaSchema ao gravar. */
    endereco: jsonb('endereco').$type<EnderecoEntrega>().notNull(),
    contingenciaCentavos: integer('contingencia_centavos'),
    contingenciaPrazoDias: integer('contingencia_prazo_dias'),
    /** Dias para postar, somados ao prazo de toda opção de frete (fatia 8c). */
    postagemDias: integer('postagem_dias').notNull().default(0),
    ...marcasDeTempo,
  },
  (t) => [
    check(
      'frete_loja_contingencia_completa',
      sql`(${t.contingenciaCentavos} is null) = (${t.contingenciaPrazoDias} is null)`,
    ),
    check(
      'frete_loja_contingencia_valida',
      sql`${t.contingenciaCentavos} >= 0 and ${t.contingenciaPrazoDias} >= 0`,
    ),
    check('frete_loja_postagem_dias', sql`${t.postagemDias} between 0 and 30`),
  ],
);
