import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { marcasDeTempo } from './colunas.js';
import { tenants } from './tenants.js';

/**
 * Integrações por loja (etapa 5, fatia 1; decisão 0008): provedor, ambiente e credenciais cifradas
 * (CofreSegredos, contexto `integracao:<loja>:<categoria>:<provedor>`). Uma ativa por categoria.
 * Ativar exige o último teste com sucesso (regra do IntegracoesService, não do banco: um novo teste
 * que falha numa integração ativa não a desliga sozinho, só avisa o lojista).
 * Só o papel app, com RLS forçado; sem DELETE; UPDATE só por coluna (migração 0019).
 */
export const integracoesLoja = pgTable(
  'integracoes_loja',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    categoria: text('categoria').notNull(),
    provedor: text('provedor').notNull(),
    ambiente: text('ambiente').notNull(),
    /** Credenciais cifradas (JSON); null para provedor sem credencial (o falso). Nunca decifradas em resposta. */
    credenciaisCifradas: text('credenciais_cifradas'),
    /** Só o fim da chave (reconhecer qual está guardada). Nunca o segredo. */
    credencialDica: text('credencial_dica'),
    ativa: boolean('ativa').notNull().default(false),
    /** Formas de pagamento aceitas por esta integração (etapa 5, fatia 4a). */
    metodos: text('metodos')
      .array()
      .notNull()
      .default(sql`'{pix}'::text[]`),
    statusConexao: text('status_conexao').notNull().default('nao_testada'),
    /** Código normalizado da última falha do teste (ErroProvedorPagamento.codigo). */
    erroCodigo: text('erro_codigo'),
    testadaEm: timestamp('testada_em', { withTimezone: true, mode: 'date' }),
    ...marcasDeTempo,
  },
  (t) => [
    unique('integracoes_loja_provedor_key').on(t.tenantId, t.categoria, t.provedor),
    uniqueIndex('integracoes_loja_ativa_key')
      .on(t.tenantId, t.categoria)
      .where(sql`${t.ativa}`),
    check('integracoes_loja_categoria_valida', sql`${t.categoria} in ('pagamento')`),
    check('integracoes_loja_provedor_valido', sql`${t.provedor} in ('falso', 'asaas')`),
    check('integracoes_loja_ambiente_valido', sql`${t.ambiente} in ('sandbox', 'producao')`),
    check(
      'integracoes_loja_status_valido',
      sql`${t.statusConexao} in ('nao_testada', 'ok', 'falhou')`,
    ),
    check(
      'integracoes_loja_erro_coerente',
      sql`(${t.statusConexao} = 'falhou') = (${t.erroCodigo} is not null)`,
    ),
    check(
      'integracoes_loja_metodos_validos',
      // Na ordem de METODOS_PAGAMENTO, sem repetição nem nulo (a API grava sempre nessa ordem).
      sql`${t.metodos}::text in ('{pix}', '{cartao}', '{pix,cartao}')`,
    ),
    check(
      'integracoes_loja_dica_curta',
      sql`${t.credencialDica} is null or length(${t.credencialDica}) <= 8`,
    ),
  ],
);
