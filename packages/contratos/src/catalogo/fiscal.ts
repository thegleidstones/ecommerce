import { z } from 'zod';

/*
 * Cadastro fiscal do produto (ARQUITETURA 8.4). Aqui só o FORMATO é validado: qual CFOP, CST ou
 * CSOSN usar em cada operação, UF e regime é regra tributária, decidida com o contador do lojista
 * e pelo módulo fiscal (dúvida registrada em docs/decisoes/0004-catalogo.md). Nada aqui bloqueia
 * salvar ou publicar: as pendências só impedem emitir a nota.
 */

const semPontuacao = (valor: string) => valor.replace(/[\s.-]/g, '');

/** NCM: 8 dígitos (aceita "6109.10.00"). */
export const ncmSchema = z
  .string()
  .transform(semPontuacao)
  .pipe(z.string().regex(/^\d{8}$/, { message: 'O NCM tem 8 dígitos.' }));

/** CEST: 7 dígitos (aceita "28.038.00"). Só quando o produto tem substituição tributária. */
export const cestSchema = z
  .string()
  .transform(semPontuacao)
  .pipe(z.string().regex(/^\d{7}$/, { message: 'O CEST tem 7 dígitos.' }));

/** Origem da mercadoria (tabela A do CST): 0 nacional, 1 a 8 importação e conteúdo importado. */
export const origemMercadoriaSchema = z.enum(['0', '1', '2', '3', '4', '5', '6', '7', '8']);
export type OrigemMercadoria = z.infer<typeof origemMercadoriaSchema>;

export const unidadeComercialSchema = z.enum(['UN', 'PC', 'PAR', 'KIT', 'CJ']);
export type UnidadeComercial = z.infer<typeof unidadeComercialSchema>;

/** CFOP: 4 dígitos, primeiro de 1 a 7. Padrão do produto para a venda; a operação pode trocar. */
export const cfopSchema = z
  .string()
  .transform(semPontuacao)
  .pipe(z.string().regex(/^[1-7]\d{3}$/, { message: 'O CFOP tem 4 dígitos.' }));

/** CST do ICMS (2 dígitos, regime normal) ou CSOSN (3 dígitos, Simples Nacional). */
export const cstCsosnSchema = z
  .string()
  .trim()
  .regex(/^\d{2,3}$/, { message: 'Use o CST (2 dígitos) ou o CSOSN (3 dígitos).' });

/** Campos fiscais na entrada: todos opcionais; `null` limpa o valor. */
export const camposFiscaisEntradaSchema = z.object({
  ncm: ncmSchema.nullable().optional(),
  cest: cestSchema.nullable().optional(),
  origem: origemMercadoriaSchema.nullable().optional(),
  unidade: unidadeComercialSchema.optional(),
  cfopPadrao: cfopSchema.nullable().optional(),
  cstCsosn: cstCsosnSchema.nullable().optional(),
});
export type CamposFiscaisEntrada = z.infer<typeof camposFiscaisEntradaSchema>;

export const camposFiscaisRespostaSchema = z.object({
  ncm: z.string().nullable(),
  cest: z.string().nullable(),
  origem: origemMercadoriaSchema.nullable(),
  unidade: unidadeComercialSchema,
  cfopPadrao: z.string().nullable(),
  cstCsosn: z.string().nullable(),
});
export type CamposFiscaisResposta = z.infer<typeof camposFiscaisRespostaSchema>;

/**
 * O que falta para emitir a nota. CFOP e CST/CSOSN entram como pendência porque, sem regra
 * fiscal da loja, a nota precisa do padrão do produto. CEST não entra: só vale para alguns NCMs.
 */
export const pendenciaFiscalSchema = z.enum(['ncm', 'origem', 'cfop', 'cst_csosn']);
export type PendenciaFiscal = z.infer<typeof pendenciaFiscalSchema>;

export function pendenciasFiscais(
  campos: Pick<CamposFiscaisResposta, 'ncm' | 'origem' | 'cfopPadrao' | 'cstCsosn'>,
): PendenciaFiscal[] {
  const pendencias: PendenciaFiscal[] = [];
  if (!campos.ncm) pendencias.push('ncm');
  if (!campos.origem) pendencias.push('origem');
  if (!campos.cfopPadrao) pendencias.push('cfop');
  if (!campos.cstCsosn) pendencias.push('cst_csosn');
  return pendencias;
}
