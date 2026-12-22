import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { VolumeFrete } from '../../../modules/frete/frete-do-pedido.js';
import { marcasDeTempo } from './colunas.js';
import { pedidos } from './pedidos.js';
import { tenants } from './tenants.js';

/*
 * Etiqueta de envio dos pedidos (etapa 5, fatia 8d; decisão 0009). Um envio por pedido (fora os
 * cancelados), uma etiqueta por volume. Só o papel app, com RLS forçado; sem DELETE; UPDATE só por
 * coluna (migrações 0027, 0028 e 0030). Regras de transição no EnviosService, nunca em trigger.
 */

const tenantId = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id);
const instante = (nome: string) => timestamp(nome, { withTimezone: true, mode: 'date' });

export const envios = pgTable(
  'envios',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    pedidoId: uuid('pedido_id').notNull(),
    /** Provedor de frete da integração que comprou (integracoes_loja.provedor). */
    provedor: text('provedor').notNull(),
    servicoId: text('servico_id').notNull(),
    nome: text('nome').notNull(),
    transportadora: text('transportadora'),
    /** Validado pelo volumeFreteSchema ao gravar: da foto do pedido ou da cotação nova. */
    volumes: jsonb('volumes').$type<VolumeFrete[]>().notNull(),
    documentoTipo: text('documento_tipo').notNull(),
    /** Chave da NF-e (44 dígitos); nula na declaração de conteúdo. Nunca em log, evento ou auditoria. */
    nfeChave: text('nfe_chave'),
    estado: text('estado').notNull().default('solicitado'),
    /** Código normalizado da última falha (nunca texto do provedor). */
    erroCodigo: text('erro_codigo'),
    /** Instante do pedido de compra: a marca do evento `envio.solicitado`. */
    solicitadoEm: instante('solicitado_em').notNull(),
    /** Instante do pedido de cancelamento: a marca do evento `envio.cancelamento_solicitado`. */
    cancelamentoSolicitadoEm: instante('cancelamento_solicitado_em'),
    /** Última tentativa de rastreio (fatia 8e): a varredura consulta uma vez por dia. */
    rastreadoEm: instante('rastreado_em'),
    /**
     * Quando soubemos da postagem e da entrega (etapa 6, fatia 2a), não a data da transportadora: o
     * prazo dos e-mails conta daqui. Nulas nos envios anteriores à migração 0030.
     */
    postadoEm: instante('postado_em'),
    entregueEm: instante('entregue_em'),
    ...marcasDeTempo,
  },
  (t) => [
    unique('envios_tenant_id_key').on(t.tenantId, t.id),
    // Um envio vigente por pedido: dois cliques não compram duas vezes.
    uniqueIndex('envios_pedido_vigente_key')
      .on(t.tenantId, t.pedidoId)
      .where(sql`${t.estado} <> 'cancelado'`),
    index('envios_tenant_pedido_idx').on(t.tenantId, t.pedidoId, t.createdAt.desc()),
    // Varredura (função envios_a_reconsultar), entre lojas.
    index('envios_solicitado_idx')
      .on(t.solicitadoEm)
      .where(sql`${t.estado} = 'solicitado'`),
    index('envios_cancelamento_idx')
      .on(t.cancelamentoSolicitadoEm)
      .where(sql`${t.estado} = 'cancelamento_solicitado'`),
    // Rastreio (função envios_a_rastrear), entre lojas.
    index('envios_rastreio_idx')
      .on(sql`coalesce(${t.rastreadoEm}, ${t.solicitadoEm})`)
      .where(sql`${t.estado} in ('comprado', 'gerado', 'postado', 'nao_entregue')`),
    foreignKey({
      name: 'envios_pedido_fk',
      columns: [t.tenantId, t.pedidoId],
      foreignColumns: [pedidos.tenantId, pedidos.id],
    }),
    check(
      'envios_estado_valido',
      sql`${t.estado} in ('solicitado', 'comprado', 'gerado', 'cancelamento_solicitado',
        'cancelado', 'falhou', 'postado', 'entregue', 'nao_entregue')`,
    ),
    check('envios_documento_valido', sql`${t.documentoTipo} in ('nfe', 'declaracao')`),
    check(
      'envios_nfe_coerente',
      sql`(${t.documentoTipo} = 'nfe') = (${t.nfeChave} is not null)
        and (${t.nfeChave} is null or ${t.nfeChave} ~ '^[0-9]{44}$')`,
    ),
    check(
      'envios_erro_codigo',
      sql`${t.erroCodigo} is null or ${t.erroCodigo} ~ '^[a-z0-9_]{1,64}$'`,
    ),
    check(
      'envios_cancelamento_coerente',
      sql`${t.estado} <> 'cancelamento_solicitado' or ${t.cancelamentoSolicitadoEm} is not null`,
    ),
    check('envios_servico', sql`length(${t.servicoId}) between 1 and 64`),
  ],
);

export const envioEtiquetas = pgTable(
  'envio_etiquetas',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    envioId: uuid('envio_id').notNull(),
    /** Índice do volume em envios.volumes. */
    volume: integer('volume').notNull(),
    /** Id da etiqueta no provedor; nulo até o carrinho responder. */
    idExterno: text('id_externo'),
    estado: text('estado').notNull().default('pendente'),
    protocolo: text('protocolo'),
    rastreio: text('rastreio'),
    ...marcasDeTempo,
  },
  (t) => [
    unique('envio_etiquetas_volume_key').on(t.tenantId, t.envioId, t.volume),
    unique('envio_etiquetas_externo_key').on(t.tenantId, t.idExterno),
    foreignKey({
      name: 'envio_etiquetas_envio_fk',
      columns: [t.tenantId, t.envioId],
      foreignColumns: [envios.tenantId, envios.id],
    }),
    check('envio_etiquetas_volume', sql`${t.volume} between 0 and 99`),
    check(
      'envio_etiquetas_estado_valido',
      sql`${t.estado} in ('pendente', 'no_carrinho', 'comprada', 'gerada', 'cancelada',
        'postada', 'entregue', 'nao_entregue')`,
    ),
    check(
      'envio_etiquetas_externo_coerente',
      sql`(${t.estado} = 'pendente') = (${t.idExterno} is null)
        and (${t.idExterno} is null or ${t.idExterno} ~ '^[A-Za-z0-9-]{1,64}$')`,
    ),
    check(
      'envio_etiquetas_codigos',
      sql`(${t.protocolo} is null or length(${t.protocolo}) <= 64)
        and (${t.rastreio} is null or length(${t.rastreio}) <= 64)`,
    ),
  ],
);
