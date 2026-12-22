import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { marcasDeTempo } from './colunas.js';
import { pedidos } from './pedidos.js';
import { tenants } from './tenants.js';

/**
 * E-mails do pedido ao comprador (etapa 6, fatia 1; decisão 0010). Uma linha por pedido e tipo: o id
 * dela é a chave de idempotência no provedor. O destinatário nunca é gravado aqui (relido do pedido).
 * Só o papel app, com RLS forçado; sem DELETE; UPDATE só por coluna (migrações 0029 e 0032).
 */
export const emailsPedido = pgTable(
  'emails_pedido',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    pedidoId: uuid('pedido_id').notNull(),
    tipo: text('tipo').notNull(),
    estado: text('estado').notNull().default('pendente'),
    /** Provedor que respondeu por último; nulo antes da primeira resposta. */
    provedor: text('provedor'),
    /** Id da mensagem no provedor; pode faltar mesmo com o e-mail enviado (resposta perdida). */
    idExterno: text('id_externo'),
    /** Motivo do `ignorado` ou código normalizado da última falha (nunca texto do provedor). */
    erroCodigo: text('erro_codigo'),
    enviadoEm: timestamp('enviado_em', { withTimezone: true, mode: 'date' }),
    /** Problema avisado pelo provedor depois do envio (fatia 2c); nulo: nenhum aviso. */
    entrega: text('entrega'),
    /** Quando o aviso chegou. */
    entregaEm: timestamp('entrega_em', { withTimezone: true, mode: 'date' }),
    ...marcasDeTempo,
  },
  (t) => [
    unique('emails_pedido_tipo_key').on(t.tenantId, t.pedidoId, t.tipo),
    // Teto de e-mails por destinatário em 24 h.
    index('emails_pedido_tipo_criado_idx').on(t.tenantId, t.tipo, t.createdAt),
    foreignKey({
      name: 'emails_pedido_pedido_fk',
      columns: [t.tenantId, t.pedidoId],
      foreignColumns: [pedidos.tenantId, pedidos.id],
    }),
    check(
      'emails_pedido_tipo_valido',
      sql`${t.tipo} in ('pedido_recebido', 'pedido_pago', 'pedido_expirado', 'pedido_enviado',
        'pedido_entregue', 'pedido_cancelado')`,
    ),
    check(
      'emails_pedido_estado_valido',
      sql`${t.estado} in ('pendente', 'enviado', 'ignorado', 'falhou')`,
    ),
    check(
      'emails_pedido_enviado_coerente',
      sql`(${t.estado} = 'enviado') = (${t.enviadoEm} is not null)`,
    ),
    check(
      'emails_pedido_erro_codigo',
      sql`(${t.erroCodigo} is null or ${t.erroCodigo} ~ '^[a-z0-9_]{1,64}$')
        and (${t.estado} not in ('ignorado', 'falhou') or ${t.erroCodigo} is not null)`,
    ),
    check(
      'emails_pedido_externo',
      sql`${t.idExterno} is null or ${t.idExterno} ~ '^[A-Za-z0-9_-]{1,128}$'`,
    ),
    check(
      'emails_pedido_entrega_valida',
      sql`${t.entrega} in ('devolvido', 'reclamado', 'bloqueado')`,
    ),
    check('emails_pedido_entrega_coerente', sql`(${t.entrega} is null) = (${t.entregaEm} is null)`),
  ],
);
