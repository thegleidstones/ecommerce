import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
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
    /**
     * Vencimento do token guardado (OAuth do frete; fatia 8a). null: credencial sem vencimento. A
     * renovação diária (integracoes_a_renovar) parte dele.
     */
    credencialExpiraEm: timestamp('credencial_expira_em', { withTimezone: true, mode: 'date' }),
    ...marcasDeTempo,
  },
  (t) => [
    unique('integracoes_loja_provedor_key').on(t.tenantId, t.categoria, t.provedor),
    uniqueIndex('integracoes_loja_ativa_key')
      .on(t.tenantId, t.categoria)
      .where(sql`${t.ativa}`),
    check('integracoes_loja_categoria_valida', sql`${t.categoria} in ('pagamento', 'frete')`),
    check(
      'integracoes_loja_provedor_valido',
      sql`(${t.categoria} = 'pagamento' and ${t.provedor} in ('falso', 'asaas'))
        or (${t.categoria} = 'frete' and ${t.provedor} in ('falso', 'melhor_envio'))`,
    ),
    check(
      'integracoes_loja_expiracao_coerente',
      sql`${t.credencialExpiraEm} is null or ${t.credenciaisCifradas} is not null`,
    ),
    // Varredura da renovação, entre lojas: só as que vencem.
    index('integracoes_loja_renovacao_idx')
      .on(t.credencialExpiraEm)
      .where(sql`${t.credencialExpiraEm} is not null`),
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
