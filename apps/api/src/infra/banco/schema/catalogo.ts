import { sql, type SQL } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { marcasDeTempo } from './colunas.js';
import { tenants } from './tenants.js';

/*
 * Catálogo (docs/modulos/produtos.md e docs/decisoes/0004-catalogo.md).
 * Chaves estrangeiras entre tabelas de loja são COMPOSTAS com tenant_id: a checagem de FK ignora
 * o RLS, então uma FK simples deixaria a loja A apontar (e descobrir) uma linha da loja B.
 * RLS, grants, partições e o índice de busca ficam na migração custom 0008_catalogo_acesso.
 */

const tenantId = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id);
const excluidoEm = () => timestamp('excluido_em', { withTimezone: true, mode: 'date' });

export const STATUS_PRODUTO = ['rascunho', 'ativo', 'arquivado'] as const;

export const produtos = pgTable(
  'produtos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    nome: text('nome').notNull(),
    slug: text('slug').notNull(),
    descricao: text('descricao'),
    marca: text('marca'),
    status: text('status', { enum: STATUS_PRODUTO }).notNull().default('rascunho'),
    ncm: text('ncm'),
    cest: text('cest'),
    origem: text('origem'),
    unidade: text('unidade').notNull().default('UN'),
    cfopPadrao: text('cfop_padrao'),
    cstCsosn: text('cst_csosn'),
    /** Atributos de marketplace até se provarem importantes (seção 8.1). */
    atributos: jsonb('atributos').$type<Record<string, unknown>>().notNull().default({}),
    /** Texto normalizado (sem acento, minúsculo) para a busca simples por trigramas. */
    buscaTexto: text('busca_texto').generatedAlwaysAs(
      (): SQL =>
        sql`lower(f_unaccent(${produtos.nome} || ' ' || coalesce(${produtos.marca}, '') || ' ' || left(coalesce(${produtos.descricao}, ''), 500)))`,
    ),
    excluidoEm: excluidoEm(),
    ...marcasDeTempo,
  },
  (t) => [
    unique('produtos_tenant_id_key').on(t.tenantId, t.id),
    uniqueIndex('produtos_tenant_slug_key').on(t.tenantId, t.slug),
    index('produtos_tenant_atualizado_idx').on(t.tenantId, t.updatedAt.desc()),
    index('produtos_tenant_status_idx').on(t.tenantId, t.status),
    check('produtos_status_valido', sql`${t.status} in ('rascunho', 'ativo', 'arquivado')`),
    check('produtos_ncm_formato', sql`${t.ncm} ~ '^[0-9]{8}$'`),
    check('produtos_cest_formato', sql`${t.cest} ~ '^[0-9]{7}$'`),
    check('produtos_origem_valida', sql`${t.origem} ~ '^[0-8]$'`),
    check('produtos_unidade_valida', sql`${t.unidade} in ('UN', 'PC', 'PAR', 'KIT', 'CJ')`),
    check('produtos_cfop_formato', sql`${t.cfopPadrao} ~ '^[1-7][0-9]{3}$'`),
    check('produtos_cst_formato', sql`${t.cstCsosn} ~ '^[0-9]{2,3}$'`),
  ],
);

export const variacoes = pgTable(
  'variacoes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    produtoId: uuid('produto_id').notNull(),
    sku: text('sku').notNull(),
    precoCentavos: integer('preco_centavos').notNull().default(0),
    precoPromocionalCentavos: integer('preco_promocional_centavos'),
    custoCentavos: integer('custo_centavos'),
    gtin: text('gtin'),
    pesoG: integer('peso_g'),
    alturaMm: integer('altura_mm'),
    larguraMm: integer('largura_mm'),
    comprimentoMm: integer('comprimento_mm'),
    ativa: boolean('ativa').notNull().default(true),
    /** Ids dos valores de opção, ordenados e unidos por vírgula ('' na variação "Única"). */
    assinatura: text('assinatura').notNull(),
    ordem: integer('ordem').notNull().default(0),
    excluidoEm: excluidoEm(),
    ...marcasDeTempo,
  },
  (t) => [
    unique('variacoes_tenant_id_key').on(t.tenantId, t.id),
    foreignKey({
      name: 'variacoes_produto_fk',
      columns: [t.tenantId, t.produtoId],
      foreignColumns: [produtos.tenantId, produtos.id],
    }),
    uniqueIndex('variacoes_tenant_sku_key')
      .on(t.tenantId, t.sku)
      .where(sql`${t.excluidoEm} is null`),
    uniqueIndex('variacoes_produto_assinatura_key')
      .on(t.tenantId, t.produtoId, t.assinatura)
      .where(sql`${t.excluidoEm} is null`),
    index('variacoes_tenant_produto_idx').on(t.tenantId, t.produtoId),
    check('variacoes_preco_valido', sql`${t.precoCentavos} >= 0`),
    check(
      'variacoes_promocional_valido',
      sql`${t.precoPromocionalCentavos} is null or (${t.precoPromocionalCentavos} >= 0 and ${t.precoPromocionalCentavos} < ${t.precoCentavos})`,
    ),
    check('variacoes_custo_valido', sql`${t.custoCentavos} is null or ${t.custoCentavos} >= 0`),
    check(
      'variacoes_medidas_validas',
      sql`coalesce(${t.pesoG}, 1) > 0 and coalesce(${t.alturaMm}, 1) > 0 and coalesce(${t.larguraMm}, 1) > 0 and coalesce(${t.comprimentoMm}, 1) > 0`,
    ),
  ],
);

export const opcoes = pgTable(
  'opcoes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    nome: text('nome').notNull(),
    ordem: integer('ordem').notNull().default(0),
    ...marcasDeTempo,
  },
  (t) => [
    unique('opcoes_tenant_id_key').on(t.tenantId, t.id),
    uniqueIndex('opcoes_tenant_nome_key').on(t.tenantId, sql`lower(${t.nome})`),
  ],
);

export const opcaoValores = pgTable(
  'opcao_valores',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    opcaoId: uuid('opcao_id').notNull(),
    valor: text('valor').notNull(),
    ordem: integer('ordem').notNull().default(0),
    corHex: text('cor_hex'),
    ...marcasDeTempo,
  },
  (t) => [
    unique('opcao_valores_tenant_id_key').on(t.tenantId, t.id),
    unique('opcao_valores_tenant_opcao_id_key').on(t.tenantId, t.opcaoId, t.id),
    foreignKey({
      name: 'opcao_valores_opcao_fk',
      columns: [t.tenantId, t.opcaoId],
      foreignColumns: [opcoes.tenantId, opcoes.id],
    }).onDelete('cascade'),
    uniqueIndex('opcao_valores_opcao_valor_key').on(t.tenantId, t.opcaoId, sql`lower(${t.valor})`),
    check('opcao_valores_cor_formato', sql`${t.corHex} ~ '^#[0-9a-fA-F]{6}$'`),
  ],
);

/** Combinação de valores de uma variação: no máximo um valor por opção. */
export const variacaoValores = pgTable(
  'variacao_valores',
  {
    tenantId: tenantId(),
    variacaoId: uuid('variacao_id').notNull(),
    opcaoId: uuid('opcao_id').notNull(),
    opcaoValorId: uuid('opcao_valor_id').notNull(),
  },
  (t) => [
    primaryKey({ name: 'variacao_valores_pkey', columns: [t.tenantId, t.variacaoId, t.opcaoId] }),
    foreignKey({
      name: 'variacao_valores_variacao_fk',
      columns: [t.tenantId, t.variacaoId],
      foreignColumns: [variacoes.tenantId, variacoes.id],
    }),
    // Restrict: um valor em uso por variação não pode ser apagado.
    foreignKey({
      name: 'variacao_valores_valor_fk',
      columns: [t.tenantId, t.opcaoId, t.opcaoValorId],
      foreignColumns: [opcaoValores.tenantId, opcaoValores.opcaoId, opcaoValores.id],
    }),
    index('variacao_valores_valor_idx').on(t.tenantId, t.opcaoValorId),
  ],
);

export const categorias = pgTable(
  'categorias',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    nome: text('nome').notNull(),
    slug: text('slug').notNull(),
    categoriaPaiId: uuid('categoria_pai_id'),
    ordem: integer('ordem').notNull().default(0),
    ...marcasDeTempo,
  },
  (t) => [
    unique('categorias_tenant_id_key').on(t.tenantId, t.id),
    uniqueIndex('categorias_tenant_slug_key').on(t.tenantId, t.slug),
    foreignKey({
      name: 'categorias_pai_fk',
      columns: [t.tenantId, t.categoriaPaiId],
      foreignColumns: [t.tenantId, t.id],
    }),
    check(
      'categorias_pai_diferente',
      sql`${t.categoriaPaiId} is null or ${t.categoriaPaiId} <> ${t.id}`,
    ),
  ],
);

export const produtoCategorias = pgTable(
  'produto_categorias',
  {
    tenantId: tenantId(),
    produtoId: uuid('produto_id').notNull(),
    categoriaId: uuid('categoria_id').notNull(),
  },
  (t) => [
    primaryKey({
      name: 'produto_categorias_pkey',
      columns: [t.tenantId, t.produtoId, t.categoriaId],
    }),
    foreignKey({
      name: 'produto_categorias_produto_fk',
      columns: [t.tenantId, t.produtoId],
      foreignColumns: [produtos.tenantId, produtos.id],
    }),
    foreignKey({
      name: 'produto_categorias_categoria_fk',
      columns: [t.tenantId, t.categoriaId],
      foreignColumns: [categorias.tenantId, categorias.id],
    }).onDelete('cascade'),
    index('produto_categorias_categoria_idx').on(t.tenantId, t.categoriaId),
  ],
);

export const STATUS_IMAGEM = ['enviando', 'processando', 'pronta', 'falhou'] as const;

/**
 * O caminho no armazenamento NÃO é guardado: é derivado de tenant, produto, id e versão
 * (infra/armazenamento/caminhos.ts), então nenhuma linha aponta para arquivo de outra loja.
 */
export const imagensProduto = pgTable(
  'imagens_produto',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    produtoId: uuid('produto_id').notNull(),
    opcaoValorId: uuid('opcao_valor_id'),
    status: text('status', { enum: STATUS_IMAGEM }).notNull().default('enviando'),
    tipoOriginal: text('tipo_original').notNull(),
    tamanhoBytes: integer('tamanho_bytes').notNull(),
    /** Incrementa a cada novo envio: muda o nome do arquivo e invalida o cache. */
    versao: integer('versao').notNull().default(1),
    larguras: integer('larguras')
      .array()
      .notNull()
      .default(sql`'{}'::integer[]`),
    ordem: integer('ordem').notNull().default(0),
    textoAlternativo: text('texto_alternativo'),
    excluidoEm: excluidoEm(),
    ...marcasDeTempo,
  },
  (t) => [
    unique('imagens_produto_tenant_id_key').on(t.tenantId, t.id),
    foreignKey({
      name: 'imagens_produto_produto_fk',
      columns: [t.tenantId, t.produtoId],
      foreignColumns: [produtos.tenantId, produtos.id],
    }),
    foreignKey({
      name: 'imagens_produto_valor_fk',
      columns: [t.tenantId, t.opcaoValorId],
      foreignColumns: [opcaoValores.tenantId, opcaoValores.id],
    }).onDelete('set null'),
    index('imagens_produto_tenant_produto_idx').on(t.tenantId, t.produtoId, t.ordem),
    check(
      'imagens_produto_status_valido',
      sql`${t.status} in ('enviando', 'processando', 'pronta', 'falhou')`,
    ),
    check(
      'imagens_produto_tipo_valido',
      sql`${t.tipoOriginal} in ('image/jpeg', 'image/png', 'image/webp')`,
    ),
    check('imagens_produto_tamanho_valido', sql`${t.tamanhoBytes} > 0`),
  ],
);

/** Saldo por variação. A reserva é um único UPDATE condicional (seção 9). */
export const estoqueSaldos = pgTable(
  'estoque_saldos',
  {
    tenantId: tenantId(),
    variacaoId: uuid('variacao_id').notNull(),
    disponivel: integer('disponivel').notNull().default(0),
    reservado: integer('reservado').notNull().default(0),
    updatedAt: marcasDeTempo.updatedAt,
  },
  (t) => [
    primaryKey({ name: 'estoque_saldos_pkey', columns: [t.tenantId, t.variacaoId] }),
    foreignKey({
      name: 'estoque_saldos_variacao_fk',
      columns: [t.tenantId, t.variacaoId],
      foreignColumns: [variacoes.tenantId, variacoes.id],
    }),
    check('estoque_saldos_nao_negativo', sql`${t.disponivel} >= 0 and ${t.reservado} >= 0`),
  ],
);

export const TIPOS_MOVIMENTACAO = [
  'entrada',
  'saida',
  'ajuste',
  'reserva',
  'liberacao',
  'baixa',
] as const;
export const ORIGENS_MOVIMENTACAO = ['painel', 'cadastro', 'pedido', 'sistema'] as const;

/**
 * Movimentações imutáveis (só INSERT e SELECT). Particionada por mês em criado_em (a migração
 * edita o CREATE TABLE gerado e cria as partições); por isso a chave é (id, criado_em).
 */
export const estoqueMovimentacoes = pgTable(
  'estoque_movimentacoes',
  {
    id: uuid('id').notNull().defaultRandom(),
    tenantId: tenantId(),
    variacaoId: uuid('variacao_id').notNull(),
    tipo: text('tipo', { enum: TIPOS_MOVIMENTACAO }).notNull(),
    quantidade: integer('quantidade').notNull(),
    saldoApos: integer('saldo_apos').notNull(),
    origem: text('origem', { enum: ORIGENS_MOVIMENTACAO }).notNull(),
    motivo: text('motivo'),
    referenciaId: uuid('referencia_id'),
    atorTipo: text('ator_tipo', { enum: ['lojista', 'equipe', 'sistema'] }).notNull(),
    atorId: uuid('ator_id'),
    criadoEm: timestamp('criado_em', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'estoque_movimentacoes_pkey', columns: [t.id, t.criadoEm] }),
    foreignKey({
      name: 'estoque_movimentacoes_variacao_fk',
      columns: [t.tenantId, t.variacaoId],
      foreignColumns: [variacoes.tenantId, variacoes.id],
    }),
    index('estoque_movimentacoes_variacao_idx').on(t.tenantId, t.variacaoId, t.criadoEm.desc()),
    check(
      'estoque_movimentacoes_tipo_valido',
      sql`${t.tipo} in ('entrada', 'saida', 'ajuste', 'reserva', 'liberacao', 'baixa')`,
    ),
    check(
      'estoque_movimentacoes_origem_valida',
      sql`${t.origem} in ('painel', 'cadastro', 'pedido', 'sistema')`,
    ),
    check(
      'estoque_movimentacoes_ator_valido',
      sql`${t.atorTipo} in ('lojista', 'equipe', 'sistema')`,
    ),
    check('estoque_movimentacoes_quantidade', sql`${t.quantidade} <> 0`),
    check('estoque_movimentacoes_saldo', sql`${t.saldoApos} >= 0`),
  ],
);

/** Slugs antigos de um produto: a vitrine responde 301 para o slug atual. */
export const slugRedirecionamentos = pgTable(
  'slug_redirecionamentos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    slugAntigo: text('slug_antigo').notNull(),
    produtoId: uuid('produto_id').notNull(),
    criadoEm: timestamp('criado_em', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [
    unique('slug_redirecionamentos_tenant_id_key').on(t.tenantId, t.id),
    uniqueIndex('slug_redirecionamentos_tenant_slug_key').on(t.tenantId, t.slugAntigo),
    foreignKey({
      name: 'slug_redirecionamentos_produto_fk',
      columns: [t.tenantId, t.produtoId],
      foreignColumns: [produtos.tenantId, produtos.id],
    }),
  ],
);
