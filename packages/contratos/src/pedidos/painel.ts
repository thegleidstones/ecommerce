import { z } from 'zod';
import { listaPaginadaSchema, paginacaoConsultaSchema } from '../catalogo/comum.js';
import { enderecoEntregaSchema } from './checkout.js';
import {
  itemPedidoSchema,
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
 * GET /painel/pedidos?status=&numero=&de=&ate=&pagina=&porPagina=
 * `de` e `ate` são dias (AAAA-MM-DD), ambos inclusivos, no fuso `FUSO_PEDIDOS_PAINEL`.
 */
export const listarPedidosConsultaSchema = paginacaoConsultaSchema
  .extend({
    status: statusPedidoSchema.optional(),
    numero: z.coerce.number().int().min(1).max(2_147_483_647).optional(),
    de: z.iso.date().optional(),
    ate: z.iso.date().optional(),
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
});
export type PedidoResumoPainel = z.infer<typeof pedidoResumoPainelSchema>;

export const listaPedidosPainelRespostaSchema = listaPaginadaSchema(pedidoResumoPainelSchema);
export type ListaPedidosPainelResposta = z.infer<typeof listaPedidosPainelRespostaSchema>;

/** Tentativa de cobrança vista pelo lojista: sem código Pix nem id no provedor. */
export const pagamentoPainelSchema = z.object({
  status: statusPagamentoSchema,
  metodo: metodoPagamentoSchema,
  valorCentavos: z.int().min(0),
  expiraEm: z.iso.datetime().nullable(),
  atualizadoEm: z.iso.datetime(),
});
export type PagamentoPainel = z.infer<typeof pagamentoPainelSchema>;

export const clientePedidoPainelSchema = z.object({
  nome: z.string(),
  email: z.string(),
  telefone: z.string(),
  /** Formato `***.456.789-**` (mascararCpf). */
  cpfMascarado: z.string().regex(/^(\*\*\*\.\d{3}\.\d{3}-\*\*|\*\*\*)$/),
});
export type ClientePedidoPainel = z.infer<typeof clientePedidoPainelSchema>;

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
});
export type PedidoDetalhePainel = z.infer<typeof pedidoDetalhePainelSchema>;

/**
 * Oculta o início e o fim do CPF (dado pessoal) no painel: 12345678909 → ***.456.789-**.
 * Qualquer valor que não seja um CPF de 11 dígitos vira `***`.
 */
export function mascararCpf(cpf: string): string {
  return /^\d{11}$/.test(cpf) ? `***.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-**` : '***';
}
