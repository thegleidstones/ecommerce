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
import type { EnderecoEntrega } from '@ecommerce/contratos';
import { variacoes } from './catalogo.js';
import { marcasDeTempo } from './colunas.js';
import { tenants } from './tenants.js';

/*
 * Pedidos, reservas, pagamentos e webhooks (etapa 4b, fatia 2; decisão 0006).
 * FKs entre tabelas de loja são compostas com tenant_id (a checagem de FK ignora o RLS).
 * RLS e grants na migração custom 0014_pedidos_acesso. Regras de transição no NestJS
 * (modules/pedidos/transicoes-pedido.ts), nunca em trigger.
 */

const tenantId = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id);
const instante = (nome: string) => timestamp(nome, { withTimezone: true, mode: 'date' });

/** Último número de pedido de cada loja. A linha travada no UPDATE serializa a numeração. */
export const pedidosNumeracao = pgTable(
  'pedidos_numeracao',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references(() => tenants.id),
    ultimoNumero: integer('ultimo_numero').notNull(),
  },
  (t) => [check('pedidos_numeracao_positivo', sql`${t.ultimoNumero} >= 1`)],
);

export const pedidos = pgTable(
  'pedidos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    numero: integer('numero').notNull(),
    status: text('status').notNull().default('aguardando_pagamento'),
    metodoPagamento: text('metodo_pagamento').notNull(),
    subtotalCentavos: integer('subtotal_centavos').notNull(),
    freteCentavos: integer('frete_centavos').notNull(),
    totalCentavos: integer('total_centavos').notNull(),
    // Cliente em colunas mínimas (LGPD: lojista controlador, plataforma operadora). CPF é
    // necessário para a nota fiscal; nunca vai para log, evento ou resposta pública.
    clienteEmail: text('cliente_email').notNull(),
    clienteNome: text('cliente_nome').notNull(),
    clienteCpf: text('cliente_cpf').notNull(),
    clienteTelefone: text('cliente_telefone').notNull(),
    /** Validado pelo enderecoEntregaSchema ao gravar e ao ler. */
    enderecoEntrega: jsonb('endereco_entrega').$type<EnderecoEntrega>().notNull(),
    chaveIdempotencia: uuid('chave_idempotencia').notNull(),
    /** HMAC do corpo normalizado e do carrinho: mesma chave com outro conteúdo é 422. */
    hashCorpo: text('hash_corpo').notNull(),
    /** HMAC do token do carrinho que criou o pedido: só ele lê o pedido pela vitrine. */
    carrinhoResumo: text('carrinho_resumo').notNull(),
    /** Validade da reserva enquanto aguarda pagamento. */
    expiraEm: instante('expira_em').notNull(),
    pagoEm: instante('pago_em'),
    encerradoEm: instante('encerrado_em'),
    ...marcasDeTempo,
  },
  (t) => [
    unique('pedidos_tenant_id_key').on(t.tenantId, t.id),
    unique('pedidos_tenant_numero_key').on(t.tenantId, t.numero),
    unique('pedidos_tenant_chave_key').on(t.tenantId, t.chaveIdempotencia),
    index('pedidos_tenant_criado_idx').on(t.tenantId, t.createdAt.desc()),
    // Lista do painel filtrada por status (etapa 4c, fatia 1).
    index('pedidos_tenant_status_criado_idx').on(t.tenantId, t.status, t.createdAt.desc()),
    index('pedidos_tenant_carrinho_idx').on(t.tenantId, t.carrinhoResumo),
    // Varredura da expiração (fatia 5), entre lojas: só pela função pedidos_a_expirar.
    index('pedidos_aguardando_expira_idx')
      .on(t.expiraEm)
      .where(sql`${t.status} = 'aguardando_pagamento'`),
    // Reconsulta das cobranças de pedidos recém-expirados (função cobrancas_a_reconsultar).
    index('pedidos_expirados_encerrado_idx')
      .on(t.encerradoEm)
      .where(sql`${t.status} = 'expirado'`),
    check('pedidos_numero_positivo', sql`${t.numero} >= 1`),
    check(
      'pedidos_status_valido',
      sql`${t.status} in ('aguardando_pagamento', 'pago', 'expirado', 'cancelado')`,
    ),
    check('pedidos_metodo_valido', sql`${t.metodoPagamento} in ('pix', 'cartao')`),
    check(
      'pedidos_totais',
      sql`${t.subtotalCentavos} >= 0 and ${t.freteCentavos} >= 0
        and ${t.totalCentavos} = ${t.subtotalCentavos} + ${t.freteCentavos}`,
    ),
    check('pedidos_cpf', sql`${t.clienteCpf} ~ '^[0-9]{11}$'`),
    check('pedidos_hash', sql`${t.hashCorpo} ~ '^[0-9a-f]{64}$'`),
    check('pedidos_carrinho_resumo', sql`${t.carrinhoResumo} ~ '^[0-9a-f]{64}$'`),
    check(
      'pedidos_datas_coerentes',
      sql`(${t.status} = 'pago') = (${t.pagoEm} is not null)
        and (${t.status} in ('expirado', 'cancelado')) = (${t.encerradoEm} is not null)`,
    ),
  ],
);

/** Foto do item na compra. Imutável (só INSERT e SELECT). */
export const pedidoItens = pgTable(
  'pedido_itens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    pedidoId: uuid('pedido_id').notNull(),
    variacaoId: uuid('variacao_id').notNull(),
    produtoNome: text('produto_nome').notNull(),
    variacaoDescricao: text('variacao_descricao').notNull(),
    sku: text('sku'),
    precoUnitarioCentavos: integer('preco_unitario_centavos').notNull(),
    quantidade: integer('quantidade').notNull(),
    totalCentavos: integer('total_centavos').notNull(),
    criadoEm: instante('criado_em').notNull().defaultNow(),
  },
  (t) => [
    unique('pedido_itens_pedido_variacao_key').on(t.tenantId, t.pedidoId, t.variacaoId),
    foreignKey({
      name: 'pedido_itens_pedido_fk',
      columns: [t.tenantId, t.pedidoId],
      foreignColumns: [pedidos.tenantId, pedidos.id],
    }),
    foreignKey({
      name: 'pedido_itens_variacao_fk',
      columns: [t.tenantId, t.variacaoId],
      foreignColumns: [variacoes.tenantId, variacoes.id],
    }),
    check('pedido_itens_quantidade', sql`${t.quantidade} >= 1`),
    check(
      'pedido_itens_total',
      sql`${t.precoUnitarioCentavos} >= 0
        and ${t.totalCentavos} = ${t.precoUnitarioCentavos} * ${t.quantidade}`,
    ),
  ],
);

/** Reserva de estoque de um item: `ativa` vira `baixada` (pago) ou `liberada` (expirou, caiu). */
export const reservasEstoque = pgTable(
  'reservas_estoque',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    pedidoId: uuid('pedido_id').notNull(),
    variacaoId: uuid('variacao_id').notNull(),
    quantidade: integer('quantidade').notNull(),
    status: text('status').notNull().default('ativa'),
    expiraEm: instante('expira_em').notNull(),
    encerradaEm: instante('encerrada_em'),
    ...marcasDeTempo,
  },
  (t) => [
    // Uma reserva não liberada por item: o pagamento tardio (fatia 5) reserva de novo um pedido
    // expirado, ao lado da reserva liberada.
    uniqueIndex('reservas_estoque_pedido_variacao_key')
      .on(t.tenantId, t.pedidoId, t.variacaoId)
      .where(sql`${t.status} <> 'liberada'`),
    foreignKey({
      name: 'reservas_estoque_pedido_fk',
      columns: [t.tenantId, t.pedidoId],
      foreignColumns: [pedidos.tenantId, pedidos.id],
    }),
    foreignKey({
      name: 'reservas_estoque_variacao_fk',
      columns: [t.tenantId, t.variacaoId],
      foreignColumns: [variacoes.tenantId, variacoes.id],
    }),
    // Busca das vencidas (fatia 5): só as ativas entram no índice.
    index('reservas_estoque_ativas_expira_idx')
      .on(t.tenantId, t.expiraEm)
      .where(sql`${t.status} = 'ativa'`),
    check('reservas_estoque_quantidade', sql`${t.quantidade} >= 1`),
    check('reservas_estoque_status_valido', sql`${t.status} in ('ativa', 'baixada', 'liberada')`),
    check('reservas_estoque_encerrada', sql`(${t.status} = 'ativa') = (${t.encerradaEm} is null)`),
  ],
);

/** Cobrança no provedor. Uma tentativa por linha (cartão recusado pode ter nova tentativa). */
export const pagamentos = pgTable(
  'pagamentos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    pedidoId: uuid('pedido_id').notNull(),
    provedor: text('provedor').notNull(),
    /** Enviada ao provedor em criarCobranca: repetir não cria segunda cobrança. */
    chaveIdempotencia: uuid('chave_idempotencia').notNull(),
    /** Id da cobrança no provedor; nulo até o provedor responder. */
    idExterno: text('id_externo'),
    metodo: text('metodo').notNull(),
    valorCentavos: integer('valor_centavos').notNull(),
    status: text('status').notNull().default('pendente'),
    /** Código Pix copia e cola (fatia 4a). Não é dado do comprador. Nulo até o provedor responder. */
    pixCopiaCola: text('pix_copia_cola'),
    /** Prazo da cobrança (o mesmo da reserva do pedido). */
    expiraEm: instante('expira_em'),
    /**
     * Página do provedor para pagar com cartão (fatura hospedada; etapa 5, fatia 4a). Só no cartão;
     * nula até o provedor responder e no provedor falso.
     */
    urlPagamento: text('url_pagamento'),
    ...marcasDeTempo,
  },
  (t) => [
    unique('pagamentos_tenant_id_key').on(t.tenantId, t.id),
    unique('pagamentos_tenant_chave_key').on(t.tenantId, t.chaveIdempotencia),
    unique('pagamentos_tenant_externo_key').on(t.tenantId, t.provedor, t.idExterno),
    index('pagamentos_pedido_idx').on(t.tenantId, t.pedidoId),
    // No máximo uma cobrança viva por pedido, mesmo com o consumidor em duas réplicas.
    uniqueIndex('pagamentos_pedido_vivo_key')
      .on(t.tenantId, t.pedidoId)
      .where(sql`${t.status} in ('pendente', 'aprovado')`),
    foreignKey({
      name: 'pagamentos_pedido_fk',
      columns: [t.tenantId, t.pedidoId],
      foreignColumns: [pedidos.tenantId, pedidos.id],
    }),
    check('pagamentos_metodo_valido', sql`${t.metodo} in ('pix', 'cartao')`),
    check('pagamentos_url_so_cartao', sql`${t.metodo} = 'cartao' or ${t.urlPagamento} is null`),
    check(
      'pagamentos_url_https',
      sql`${t.urlPagamento} is null or (${t.urlPagamento} like 'https://%' and length(${t.urlPagamento}) <= 500)`,
    ),
    check('pagamentos_valor', sql`${t.valorCentavos} > 0`),
    check(
      'pagamentos_status_valido',
      sql`${t.status} in ('pendente', 'aprovado', 'recusado', 'cancelado', 'estornado')`,
    ),
  ],
);

/**
 * Webhooks recebidos, para deduplicar e auditar. Imutável (só INSERT e SELECT). Sem partição
 * por ora: a unicidade do evento externo precisa valer em todo o histórico (decisão 0006).
 */
export const webhooksRecebidos = pgTable(
  'webhooks_recebidos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    provedor: text('provedor').notNull(),
    eventoExternoId: text('evento_externo_id').notNull(),
    corpo: jsonb('corpo').$type<unknown>().notNull(),
    recebidoEm: instante('recebido_em').notNull().defaultNow(),
  },
  (t) => [
    unique('webhooks_recebidos_evento_key').on(t.tenantId, t.provedor, t.eventoExternoId),
    index('webhooks_recebidos_recebido_idx').on(t.tenantId, t.recebidoEm),
  ],
);
