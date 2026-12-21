import { z } from 'zod';
import { metodoPagamentoSchema, metodosPagamentoIntegracaoSchema } from '../pedidos/pedidos.js';

/*
 * Integrações por loja (etapa 5, fatia 1; decisão 0008). Cada loja liga o próprio provedor, com as
 * próprias credenciais (o dinheiro vai direto para a conta do lojista). As credenciais entram pelo
 * PUT e nunca voltam: a resposta traz só se estão configuradas e uma dica (fim da chave).
 */

/** Categorias de integração: pagamento e frete (etapa 5, fatia 8a; decisão 0009). */
export const categoriaIntegracaoSchema = z.enum(['pagamento', 'frete']);
export type CategoriaIntegracao = z.infer<typeof categoriaIntegracaoSchema>;

/** Provedores de pagamento: o falso (teste) e o Asaas (etapa 5, fatia 3b). */
export const provedorPagamentoSchema = z.enum(['falso', 'asaas']);
export type ProvedorPagamentoNome = z.infer<typeof provedorPagamentoSchema>;

/** Provedores de frete: o falso (valor fixo, teste) e o Melhor Envio (etapa 5, fatia 8a). */
export const provedorFreteSchema = z.enum(['falso', 'melhor_envio']);
export type ProvedorFreteNome = z.infer<typeof provedorFreteSchema>;

export const ambienteIntegracaoSchema = z.enum(['sandbox', 'producao']);
export type AmbienteIntegracao = z.infer<typeof ambienteIntegracaoSchema>;

export const statusConexaoSchema = z.enum(['nao_testada', 'ok', 'falhou']);
export type StatusConexao = z.infer<typeof statusConexaoSchema>;

/**
 * Chave de API do Asaas (no Asaas: Integrações > Chaves de API). Sem espaço; o tamanho é folgado
 * porque a documentação não fixa o formato. Nunca volta em resposta.
 */
export const chaveApiAsaasSchema = z
  .string()
  .trim()
  .min(30)
  .max(300)
  .regex(/^\S+$/, { message: 'a chave não pode ter espaço' });

/**
 * PUT /painel/integracoes/pagamento/:provedor (conectar ou trocar as credenciais). O provedor vem
 * do caminho e entra aqui para discriminar as credenciais de cada um. O falso não tem credencial e
 * só existe em sandbox. O Asaas exige o ambiente e a chave de API; o token do webhook é gerado pela
 * API (o strictObject recusa qualquer outro campo vindo do cliente).
 */
export const conectarIntegracaoSchema = z.discriminatedUnion('provedor', [
  z.strictObject({
    provedor: z.literal('falso'),
    ambiente: z.literal('sandbox').default('sandbox'),
    credenciais: z.strictObject({}).default({}),
  }),
  z.strictObject({
    provedor: z.literal('asaas'),
    ambiente: ambienteIntegracaoSchema,
    credenciais: z.strictObject({ chaveApi: chaveApiAsaasSchema }),
  }),
]);
export type ConectarIntegracao = z.infer<typeof conectarIntegracaoSchema>;

/**
 * PUT /painel/integracoes/frete/:provedor. Só o falso: o Melhor Envio conecta pela autorização
 * (OAuth), nunca com credencial digitada.
 */
export const conectarFreteSchema = z.strictObject({
  provedor: z.literal('falso'),
  ambiente: z.literal('sandbox').default('sandbox'),
  credenciais: z.strictObject({}).default({}),
});
export type ConectarFrete = z.infer<typeof conectarFreteSchema>;

/** POST /painel/integracoes/frete/melhor_envio/autorizar: a conta de qual ambiente. */
export const autorizarFreteSchema = z.strictObject({ ambiente: ambienteIntegracaoSchema });
export type AutorizarFrete = z.infer<typeof autorizarFreteSchema>;

/** Página do Melhor Envio em que o lojista autoriza a plataforma. */
export const autorizacaoFreteRespostaSchema = z.object({ url: z.url({ protocol: /^https?$/ }) });
export type AutorizacaoFreteResposta = z.infer<typeof autorizacaoFreteRespostaSchema>;

/**
 * POST /painel/integracoes/frete/melhor_envio/concluir: o que voltou na URL de retorno. Os dois
 * valem como segredo (uso único): nunca em log.
 */
export const concluirAutorizacaoFreteSchema = z.strictObject({
  code: z.string().min(1).max(4096),
  state: z.string().min(1).max(128),
});
export type ConcluirAutorizacaoFrete = z.infer<typeof concluirAutorizacaoFreteSchema>;

/** Corpo do PUT (sem o provedor, que vem do caminho). */
export const conectarIntegracaoCorpoSchema = z
  .strictObject({
    ambiente: ambienteIntegracaoSchema.optional(),
    credenciais: z.record(z.string(), z.unknown()).optional(),
  })
  .default({});
export type ConectarIntegracaoCorpo = z.infer<typeof conectarIntegracaoCorpoSchema>;

/**
 * PUT /painel/integracoes/pagamento/:provedor/metodos (etapa 5, fatia 4a): as formas de pagamento
 * aceitas. Cada uma precisa ser suportada pelo provedor (senão, 400). Não exige novo teste.
 */
export const alterarMetodosIntegracaoSchema = z.strictObject({
  metodos: metodosPagamentoIntegracaoSchema,
});
export type AlterarMetodosIntegracao = z.infer<typeof alterarMetodosIntegracaoSchema>;

/** Código normalizado de falha: minúsculas, dígitos e sublinhado (ex.: `credenciais_ilegiveis`). */
export const erroCodigoIntegracaoSchema = z.string().regex(/^[a-z0-9_]{1,64}$/);

/** Campos comuns às categorias, sem segredo. */
const integracaoComum = {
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
};

export const integracaoPagamentoRespostaSchema = z.object({
  categoria: z.literal('pagamento'),
  ...integracaoComum,
  /** Formas de pagamento que a loja aceita por esta integração (etapa 5, fatia 4a). */
  metodos: metodosPagamentoIntegracaoSchema,
  /** Formas que o provedor suporta (o que a tela deixa marcar). */
  metodosSuportados: z.array(metodoPagamentoSchema),
});
export type IntegracaoPagamentoResposta = z.infer<typeof integracaoPagamentoRespostaSchema>;

export const integracaoFreteRespostaSchema = z.object({
  categoria: z.literal('frete'),
  ...integracaoComum,
});
export type IntegracaoFreteResposta = z.infer<typeof integracaoFreteRespostaSchema>;

/** Uma integração da loja, sem segredo. */
export const integracaoRespostaSchema = z.discriminatedUnion('categoria', [
  integracaoPagamentoRespostaSchema,
  integracaoFreteRespostaSchema,
]);
export type IntegracaoResposta = z.infer<typeof integracaoRespostaSchema>;

/** GET /painel/integracoes. `provedores*`: os que a loja pode conectar neste ambiente. */
export const listaIntegracoesRespostaSchema = z.object({
  integracoes: z.array(integracaoRespostaSchema),
  provedoresPagamento: z.array(provedorPagamentoSchema),
  provedoresFrete: z.array(provedorFreteSchema),
});
export type ListaIntegracoesResposta = z.infer<typeof listaIntegracoesRespostaSchema>;

/** Corpo dos 409 das rotas de integração. */
export const integracaoConflitoSchema = z.object({
  motivo: z.enum([
    /** Ativar exige o último teste de conexão com sucesso. */
    'conexao_nao_testada',
    /** Ativar um provedor de frete que gera etiqueta exige os dados de envio (remetente). */
    'remetente_incompleto',
    /** Outra ativação da mesma categoria terminou antes. */
    'em_andamento',
    /** O provedor de frete já conecta e testa, mas a cotação dele só chega na fatia 8c. */
    'cotacao_indisponivel',
    /** A autorização não vale mais: testar não resolve, só autorizar de novo. */
    'reautorizar',
  ]),
});
export type IntegracaoConflito = z.infer<typeof integracaoConflitoSchema>;
