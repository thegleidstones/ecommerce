import { z } from 'zod';
import { listaPaginadaSchema, paginacaoConsultaSchema } from './comum.js';

export const tipoMovimentacaoSchema = z.enum([
  'entrada',
  'saida',
  'ajuste',
  'reserva',
  'liberacao',
  'baixa',
]);
export type TipoMovimentacao = z.infer<typeof tipoMovimentacaoSchema>;

export const origemMovimentacaoSchema = z.enum(['painel', 'cadastro', 'pedido', 'sistema']);
export type OrigemMovimentacao = z.infer<typeof origemMovimentacaoSchema>;

/** GET /painel/estoque?produtoId= */
export const listarSaldosConsultaSchema = z.object({ produtoId: z.uuid() });
export type ListarSaldosConsulta = z.infer<typeof listarSaldosConsultaSchema>;

export const saldoRespostaSchema = z.object({
  variacaoId: z.uuid(),
  sku: z.string(),
  disponivel: z.int(),
  reservado: z.int(),
});
export type SaldoResposta = z.infer<typeof saldoRespostaSchema>;

export const listaSaldosRespostaSchema = z.object({ itens: z.array(saldoRespostaSchema) });
export type ListaSaldosResposta = z.infer<typeof listaSaldosRespostaSchema>;

/**
 * PUT /painel/estoque/:variacaoId. Saldo absoluto (o que o lojista contou): a API calcula a
 * diferença e grava a movimentação. Repetir o mesmo valor não gera nova movimentação.
 */
export const ajustarEstoqueEntradaSchema = z.object({
  disponivel: z.int().min(0).max(1_000_000),
  /** Saldo que o lojista viu. Se mudou nesse meio tempo (venda, reserva), a API responde 409. */
  disponivelEsperado: z.int().min(0).optional(),
  /** Texto livre: fica só na movimentação, nunca na auditoria. */
  motivo: z.string().trim().max(200).optional(),
});
export type AjustarEstoqueEntrada = z.infer<typeof ajustarEstoqueEntradaSchema>;

export const movimentacaoRespostaSchema = z.object({
  id: z.uuid(),
  variacaoId: z.uuid(),
  tipo: tipoMovimentacaoSchema,
  quantidade: z.int(),
  saldoApos: z.int(),
  origem: origemMovimentacaoSchema,
  motivo: z.string().nullable(),
  criadoEm: z.iso.datetime(),
});
export type MovimentacaoResposta = z.infer<typeof movimentacaoRespostaSchema>;

export const listarMovimentacoesConsultaSchema = paginacaoConsultaSchema;
export type ListarMovimentacoesConsulta = z.infer<typeof listarMovimentacoesConsultaSchema>;

export const listaMovimentacoesRespostaSchema = listaPaginadaSchema(movimentacaoRespostaSchema);
export type ListaMovimentacoesResposta = z.infer<typeof listaMovimentacoesRespostaSchema>;
