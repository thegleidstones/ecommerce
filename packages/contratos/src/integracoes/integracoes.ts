import { z } from 'zod';

/*
 * Integrações por loja (etapa 5, fatia 1; decisão 0008). Cada loja liga o próprio provedor, com as
 * próprias credenciais (o dinheiro vai direto para a conta do lojista). As credenciais entram pelo
 * PUT e nunca voltam: a resposta traz só se estão configuradas e uma dica (fim da chave).
 */

/** Categorias de integração. Por ora só pagamento; frete entra com o Melhor Envio. */
export const categoriaIntegracaoSchema = z.enum(['pagamento']);
export type CategoriaIntegracao = z.infer<typeof categoriaIntegracaoSchema>;

/** Provedores de pagamento. Só o falso até o Asaas (fatia 3). */
export const provedorPagamentoSchema = z.enum(['falso']);
export type ProvedorPagamentoNome = z.infer<typeof provedorPagamentoSchema>;

export const ambienteIntegracaoSchema = z.enum(['sandbox', 'producao']);
export type AmbienteIntegracao = z.infer<typeof ambienteIntegracaoSchema>;

export const statusConexaoSchema = z.enum(['nao_testada', 'ok', 'falhou']);
export type StatusConexao = z.infer<typeof statusConexaoSchema>;

/**
 * PUT /painel/integracoes/pagamento/:provedor (conectar ou trocar as credenciais). O provedor vem
 * do caminho e entra aqui para discriminar as credenciais de cada um. O falso não tem credencial e
 * só existe em sandbox.
 */
export const conectarIntegracaoSchema = z.discriminatedUnion('provedor', [
  z.strictObject({
    provedor: z.literal('falso'),
    ambiente: z.literal('sandbox').default('sandbox'),
    credenciais: z.strictObject({}).default({}),
  }),
]);
export type ConectarIntegracao = z.infer<typeof conectarIntegracaoSchema>;

/** Corpo do PUT (sem o provedor, que vem do caminho). */
export const conectarIntegracaoCorpoSchema = z
  .strictObject({
    ambiente: ambienteIntegracaoSchema.optional(),
    credenciais: z.record(z.string(), z.unknown()).optional(),
  })
  .default({});
export type ConectarIntegracaoCorpo = z.infer<typeof conectarIntegracaoCorpoSchema>;

/** Código normalizado de falha: minúsculas, dígitos e sublinhado (ex.: `credenciais_ilegiveis`). */
export const erroCodigoIntegracaoSchema = z.string().regex(/^[a-z0-9_]{1,64}$/);

/** Uma integração da loja, sem segredo. */
export const integracaoRespostaSchema = z.object({
  categoria: categoriaIntegracaoSchema,
  provedor: z.string(),
  ambiente: ambienteIntegracaoSchema,
  /** As credenciais que o provedor exige estão guardadas (o falso não exige nenhuma). */
  configurada: z.boolean(),
  /** Só o fim da chave (ex.: "…a1b2"), para o lojista reconhecer qual está guardada. */
  credencialDica: z.string().nullable(),
  ativa: z.boolean(),
  statusConexao: statusConexaoSchema,
  /**
   * Código normalizado da última falha do teste (nunca a resposta crua do provedor). A tela mostra
   * código desconhecido como erro genérico.
   */
  erroCodigo: erroCodigoIntegracaoSchema.nullable(),
  testadaEm: z.iso.datetime().nullable(),
  atualizadaEm: z.iso.datetime(),
});
export type IntegracaoResposta = z.infer<typeof integracaoRespostaSchema>;

/** GET /painel/integracoes. `provedoresPagamento`: os que a loja pode conectar neste ambiente. */
export const listaIntegracoesRespostaSchema = z.object({
  integracoes: z.array(integracaoRespostaSchema),
  provedoresPagamento: z.array(provedorPagamentoSchema),
});
export type ListaIntegracoesResposta = z.infer<typeof listaIntegracoesRespostaSchema>;

/** Corpo dos 409 das rotas de integração. */
export const integracaoConflitoSchema = z.object({
  motivo: z.enum([
    /** Ativar exige o último teste de conexão com sucesso. */
    'conexao_nao_testada',
    /** Outra ativação da mesma categoria terminou antes. */
    'em_andamento',
  ]),
});
export type IntegracaoConflito = z.infer<typeof integracaoConflitoSchema>;
