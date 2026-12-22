import { z } from 'zod';
import { listaPaginadaSchema, paginacaoConsultaSchema } from '../catalogo/comum.js';
import { envioPainelSchema, estadoEnvioSchema } from '../envios/envios.js';
import { enderecoEntregaSchema } from './checkout.js';
import {
  estadoContestacaoSchema,
  estadoEstornoSchema,
  itemPedidoSchema,
  motivoDivergenciaSchema,
  metodoPagamentoSchema,
  statusPagamentoSchema,
  statusPedidoSchema,
} from './pedidos.js';

/*
 * Pedidos no painel do lojista (etapa 4c, fatia 1; decisão 0007). Só leitura, permissão
 * `pedidos.ler`. O CPF do cliente sai sempre mascarado: o completo nunca deixa a API.
 */

/**
 * Fuso em que o período (`de`/`ate`) é lido. Fixo por ora: todas as lojas estão no Brasil e a loja
 * ainda não guarda o próprio fuso (pendência na 0007).
 */
export const FUSO_PEDIDOS_PAINEL = 'America/Sao_Paulo';

/**
 * GET /painel/pedidos?status=&numero=&de=&ate=&aDevolver=&problemaPagamento=&contestacaoAberta=&aEnviar=&pagina=&porPagina=
 * `de` e `ate` são dias (AAAA-MM-DD), ambos inclusivos, no fuso `FUSO_PEDIDOS_PAINEL`.
 * `aDevolver=true` (etapa 5, fatia 5a): só pedidos com pagamento divergente ainda não devolvido.
 * `problemaPagamento=true` (fatia 6b): só pedidos com contestação aberta ou estornados por fora do
 * painel. `contestacaoAberta=true`: só os com contestação aberta (a contagem da faixa do painel).
 * `aEnviar=true` (fatia 8e): só pedidos pagos, sem pagamento estornado ou contestado, cujo envio
 * ainda não foi postado (ou nem existe).
 */
export const listarPedidosConsultaSchema = paginacaoConsultaSchema
  .extend({
    status: statusPedidoSchema.optional(),
    numero: z.coerce.number().int().min(1).max(2_147_483_647).optional(),
    de: z.iso.date().optional(),
    ate: z.iso.date().optional(),
    aDevolver: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
    problemaPagamento: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
    contestacaoAberta: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
    aEnviar: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
  })
  .refine((c) => !c.de || !c.ate || c.de <= c.ate, {
    message: 'A data inicial deve ser anterior ou igual à final.',
    path: ['ate'],
  });
export type ListarPedidosConsulta = z.infer<typeof listarPedidosConsultaSchema>;

export const pedidoResumoPainelSchema = z.object({
  id: z.uuid(),
  numero: z.int().min(1),
  status: statusPedidoSchema,
  metodoPagamento: metodoPagamentoSchema,
  totalCentavos: z.int().min(0),
  /** Soma das quantidades dos itens. */
  quantidadeItens: z.int().min(1),
  clienteNome: z.string(),
  criadoEm: z.iso.datetime(),
  pagoEm: z.iso.datetime().nullable(),
  /**
   * Algum pagamento do pedido recebeu dinheiro que precisa voltar ao comprador e ainda não voltou
   * (divergente sem estorno concluído; etapa 5, fatia 5a).
   */
  aDevolver: z.boolean(),
  /** Algum pagamento do pedido tem contestação (chargeback) aberta (etapa 5, fatia 6b). */
  contestacaoAberta: z.boolean(),
  /** Algum pagamento do pedido foi estornado por fora do painel, na conta do provedor (fatia 6b). */
  estornadoFora: z.boolean(),
  /**
   * Estado do envio vigente ou, sem ele, do último cancelado (fatia 8e). null: nenhuma etiqueta
   * pedida.
   */
  envioEstado: estadoEnvioSchema.nullable(),
});
export type PedidoResumoPainel = z.infer<typeof pedidoResumoPainelSchema>;

export const listaPedidosPainelRespostaSchema = listaPaginadaSchema(pedidoResumoPainelSchema);
export type ListaPedidosPainelResposta = z.infer<typeof listaPedidosPainelRespostaSchema>;

/** Código normalizado da falha do estorno (nunca texto do provedor). */
export const erroCodigoEstornoSchema = z.string().regex(/^[a-z0-9_]{1,64}$/);

/** Estorno de um pagamento divergente (etapa 5, fatia 5a). */
export const estornoPainelSchema = z.object({
  estado: estadoEstornoSchema,
  solicitadoEm: z.iso.datetime(),
  /** Só em `falhou`. */
  erroCodigo: erroCodigoEstornoSchema.nullable(),
});
export type EstornoPainel = z.infer<typeof estornoPainelSchema>;

/** Tentativa de cobrança vista pelo lojista: sem código Pix nem id no provedor. */
export const pagamentoPainelSchema = z.object({
  /** Para a rota de estorno (etapa 5, fatia 5a). */
  id: z.uuid(),
  status: statusPagamentoSchema,
  metodo: metodoPagamentoSchema,
  valorCentavos: z.int().min(0),
  expiraEm: z.iso.datetime().nullable(),
  atualizadoEm: z.iso.datetime(),
  /** O dinheiro entrou e o pedido não pôde ser pago: precisa voltar ao comprador (fatia 5a). */
  divergencia: motivoDivergenciaSchema.nullable(),
  /**
   * Quanto o comprador realmente pagou (etapa 5, fatia 5b). Só com divergência; no motivo `valor`
   * difere de `valorCentavos`, e é este o valor que o estorno devolve.
   */
  valorRecebidoCentavos: z.int().min(0).nullable(),
  estorno: estornoPainelSchema.nullable(),
  /**
   * Calculado pela API: divergente, sem estorno em andamento ou concluído, e com o provedor do
   * pagamento ainda disponível na loja. Quem pode estornar é outra pergunta (`pagamentos.estornar`).
   */
  estornavel: z.boolean(),
  /**
   * O provedor devolveu o dinheiro sem estorno pedido pelo painel (estorno feito à mão na conta do
   * provedor; etapa 5, fatia 6a). O pedido continua como estava.
   */
  estornadoForaEm: z.iso.datetime().nullable(),
  /** Contestação (chargeback) do pagamento, vista pela conciliação (fatia 6a). */
  contestacao: estadoContestacaoSchema.nullable(),
  /** Quando a contestação foi aberta (só com `contestacao`). */
  contestacaoEm: z.iso.datetime().nullable(),
});
export type PagamentoPainel = z.infer<typeof pagamentoPainelSchema>;

/**
 * Aviso do provedor de e-mail sobre o endereço do cliente (etapa 6, fatia 2c; decisão 0010):
 * `devolvido` (o e-mail voltou), `reclamado` (o cliente o marcou como spam) ou `bloqueado` (o endereço
 * já estava na lista de bloqueio do provedor, talvez por causa de outra loja).
 */
export const emailProblemaSchema = z.enum(['devolvido', 'reclamado', 'bloqueado']);
export type EmailProblema = z.infer<typeof emailProblemaSchema>;

export const clientePedidoPainelSchema = z.object({
  nome: z.string(),
  email: z.string(),
  /** O e-mail não chega ao cliente. Com `default`: o painel novo aceita a API antiga. */
  emailProblema: emailProblemaSchema.nullable().default(null),
  telefone: z.string(),
  /** Formato `***.456.789-**` (mascararCpf). */
  cpfMascarado: z.string().regex(/^(\*\*\*\.\d{3}\.\d{3}-\*\*|\*\*\*)$/),
});
export type ClientePedidoPainel = z.infer<typeof clientePedidoPainelSchema>;

/**
 * Por que um pedido não pode ser cancelado (etapa 5, fatia 9a):
 *   - `nao_pago`: o pedido não está pago (inclusive já cancelado);
 *   - `etiqueta_ativa`: há etiqueta em andamento, comprada ou gerada: cancele a etiqueta antes;
 *   - `ja_enviado`: a transportadora já recebeu o pacote (ou um dos volumes);
 *   - `contestacao_aberta`: chargeback em disputa, o provedor decide;
 *   - `pagamento_indisponivel`: não há pagamento a devolver, ou o provedor dele não está disponível.
 */
export const motivoNaoCancelavelSchema = z.enum([
  'nao_pago',
  'etiqueta_ativa',
  'ja_enviado',
  'contestacao_aberta',
  'pagamento_indisponivel',
]);
export type MotivoNaoCancelavel = z.infer<typeof motivoNaoCancelavelSchema>;

/** Situação do cancelamento no detalhe do pedido. `motivo` só quando não é permitido. */
export const cancelamentoPedidoPainelSchema = z.object({
  permitido: z.boolean(),
  motivo: motivoNaoCancelavelSchema.nullable(),
});
export type CancelamentoPedidoPainel = z.infer<typeof cancelamentoPedidoPainelSchema>;

/** GET /painel/pedidos/:id */
export const pedidoDetalhePainelSchema = pedidoResumoPainelSchema.extend({
  subtotalCentavos: z.int().min(0),
  freteCentavos: z.int().min(0),
  itens: z.array(itemPedidoSchema).min(1),
  /** Todas as tentativas, da mais recente para a mais antiga. */
  pagamentos: z.array(pagamentoPainelSchema),
  cliente: clientePedidoPainelSchema,
  enderecoEntrega: enderecoEntregaSchema,
  /** Validade da reserva enquanto aguardava pagamento. */
  expiraEm: z.iso.datetime(),
  /** Quando expirou ou foi cancelado. */
  encerradoEm: z.iso.datetime().nullable(),
  /**
   * Envio do pedido (etapa 5, fatia 8d): o vigente ou, sem ele, o último cancelado. null: nenhuma
   * etiqueta pedida.
   */
  envio: envioPainelSchema.nullable(),
  /**
   * Calculado pela API: pedido pago, sem pagamento estornado ou contestado, e a loja com frete ativo
   * que gera etiqueta. Quem pode comprar é outra pergunta (`envios.gerir`).
   */
  podeGerirEnvio: z.boolean(),
  /**
   * Calculado pela API (etapa 5, fatia 9a). Quem pode cancelar é outra pergunta (`pedidos.cancelar`).
   * Com `default`: o painel novo aceita a API antiga.
   */
  cancelamento: cancelamentoPedidoPainelSchema.default({ permitido: false, motivo: null }),
});
export type PedidoDetalhePainel = z.infer<typeof pedidoDetalhePainelSchema>;

/**
 * Oculta o início e o fim do CPF (dado pessoal) no painel: 12345678909 → ***.456.789-**.
 * Qualquer valor que não seja um CPF de 11 dígitos vira `***`.
 */
export function mascararCpf(cpf: string): string {
  return /^\d{11}$/.test(cpf) ? `***.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-**` : '***';
}

/**
 * POST /painel/pedidos/:id/pagamentos/:pagamentoId/estornar (etapa 5, fatia 5a), corpo vazio. Só o
 * dono (`pagamentos.estornar`). 202 com o pagamento atualizado (`pagamentoPainelSchema`, estorno
 * `solicitado`); o desfecho aparece no detalhe do pedido. 404 se o pagamento não é do pedido da loja.
 */
export const estornoConflitoSchema = z.object({
  mensagem: z.string(),
  /**
   * `nao_estornavel`: o pagamento não é divergente, já foi devolvido ou o provedor não está mais
   * disponível. `estorno_em_andamento`: já há um estorno solicitado.
   */
  motivo: z.enum(['nao_estornavel', 'estorno_em_andamento']),
});
export type EstornoConflito = z.infer<typeof estornoConflitoSchema>;

/**
 * POST /painel/pedidos/:id/cancelar (etapa 5, fatia 9a), corpo vazio. Dono e gerente
 * (`pedidos.cancelar`). 202 com o detalhe (`pedidoDetalhePainelSchema`): o pedido já sai `cancelado`
 * e os itens de volta ao estoque; a devolução do dinheiro roda no worker. 404 se o pedido não é da
 * loja; 409 com este corpo.
 */
export const cancelamentoConflitoSchema = z.object({
  mensagem: z.string(),
  motivo: motivoNaoCancelavelSchema,
});
export type CancelamentoConflito = z.infer<typeof cancelamentoConflitoSchema>;
