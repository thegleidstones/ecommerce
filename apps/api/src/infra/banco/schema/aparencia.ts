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
  uuid,
} from 'drizzle-orm/pg-core';
import { marcasDeTempo } from './colunas.js';
import { tenants } from './tenants.js';

/*
 * Aparência da loja, tema fase 1 (plano da etapa 4, fatia 3; ARQUITETURA 8.9).
 * O JSON do tema é validado pelo temaSchema (@ecommerce/contratos) ao gravar E ao ler.
 * RLS e grants na migração custom 0012_aparencia_acesso.
 */

const tenantId = () =>
  uuid('tenant_id')
    .notNull()
    .references(() => tenants.id);

/** Uma linha por loja: rascunho em edição e o tema publicado (que a vitrine lê). */
export const temasLoja = pgTable(
  'temas_loja',
  {
    tenantId: uuid('tenant_id')
      .primaryKey()
      .references(() => tenants.id),
    rascunho: jsonb('rascunho').$type<unknown>().notNull(),
    /** Sobe a cada rascunho salvo: controle de edição simultânea (409). */
    revisao: integer('revisao').notNull().default(1),
    publicado: jsonb('publicado').$type<unknown>(),
    /** Versão publicada (0 = nunca publicou). */
    versao: integer('versao').notNull().default(0),
    /** Revisão do rascunho que foi publicada: publicar de novo a mesma revisão não cria versão. */
    revisaoPublicada: integer('revisao_publicada'),
    publicadoEm: timestamp('publicado_em', { withTimezone: true, mode: 'date' }),
    ...marcasDeTempo,
  },
  (t) => [
    check('temas_loja_revisao_valida', sql`${t.revisao} >= 1`),
    check(
      'temas_loja_publicacao_coerente',
      sql`(${t.versao} = 0 and ${t.publicado} is null and ${t.publicadoEm} is null and ${t.revisaoPublicada} is null)
       or (${t.versao} > 0 and ${t.publicado} is not null and ${t.publicadoEm} is not null and ${t.revisaoPublicada} is not null)`,
    ),
  ],
);

/**
 * Histórico das publicações (imutável): base para "voltar à anterior" na tela Aparência (4c).
 * Quem publicou fica só na auditoria_loja (tema.publicado): nenhum dado pessoal em tabela imutável.
 */
export const temasLojaVersoes = pgTable(
  'temas_loja_versoes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    versao: integer('versao').notNull(),
    tema: jsonb('tema').$type<unknown>().notNull(),
    publicadoEm: timestamp('publicado_em', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('temas_loja_versoes_tenant_versao_key').on(t.tenantId, t.versao),
    foreignKey({
      name: 'temas_loja_versoes_tema_fk',
      columns: [t.tenantId],
      foreignColumns: [temasLoja.tenantId],
    }),
    check('temas_loja_versoes_versao_valida', sql`${t.versao} >= 1`),
  ],
);

export const STATUS_IMAGEM_LOJA = ['enviando', 'processando', 'pronta', 'falhou'] as const;

/**
 * Imagens da loja que não são de produto (logo e banners do tema). O envio e o processamento
 * chegam na etapa 4c, com a tela Aparência; por ora o tema só as referencia e confere.
 */
export const imagensLoja = pgTable(
  'imagens_loja',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: tenantId(),
    status: text('status', { enum: STATUS_IMAGEM_LOJA }).notNull().default('enviando'),
    tipoOriginal: text('tipo_original').notNull(),
    tamanhoBytes: integer('tamanho_bytes').notNull(),
    /** Incrementa a cada novo envio: muda o nome do arquivo e invalida o cache. */
    versao: integer('versao').notNull().default(1),
    larguras: integer('larguras')
      .array()
      .notNull()
      .default(sql`'{}'::integer[]`),
    excluidoEm: timestamp('excluido_em', { withTimezone: true, mode: 'date' }),
    ...marcasDeTempo,
  },
  (t) => [
    unique('imagens_loja_tenant_id_key').on(t.tenantId, t.id),
    index('imagens_loja_tenant_criado_idx').on(t.tenantId, t.createdAt.desc()),
    check(
      'imagens_loja_status_valido',
      sql`${t.status} in ('enviando', 'processando', 'pronta', 'falhou')`,
    ),
    check(
      'imagens_loja_tipo_valido',
      sql`${t.tipoOriginal} in ('image/jpeg', 'image/png', 'image/webp')`,
    ),
    check('imagens_loja_tamanho_valido', sql`${t.tamanhoBytes} > 0`),
    check('imagens_loja_versao_valida', sql`${t.versao} >= 1`),
  ],
);
