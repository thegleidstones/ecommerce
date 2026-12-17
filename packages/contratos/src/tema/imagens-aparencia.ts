import { z } from 'zod';
import {
  solicitarEnvioImagemEntradaSchema,
  statusImagemSchema,
  versaoImagemSchema,
} from '../catalogo/imagens.js';

/*
 * Imagens da aparência da loja (logo e banners do tema; tabela imagens_loja). Mesmo fluxo das
 * imagens do produto: PUT assinado direto ao armazenamento, confirmação e versões WebP pelo worker.
 * A resposta do envio é a mesma (envioImagemRespostaSchema).
 */

/** Imagens da aparência por loja (logo + 5 banners, com folga para trocas). */
export const LIMITE_IMAGENS_APARENCIA = 20;

/** POST /painel/aparencia/imagens/envio e POST /painel/aparencia/imagens/:id/substituir */
export const solicitarEnvioImagemAparenciaEntradaSchema = solicitarEnvioImagemEntradaSchema
  .pick({ tipo: true, tamanhoBytes: true })
  .strict();
export type SolicitarEnvioImagemAparenciaEntrada = z.infer<
  typeof solicitarEnvioImagemAparenciaEntradaSchema
>;

export const imagemAparenciaRespostaSchema = z.object({
  id: z.uuid(),
  status: statusImagemSchema,
  /** Vazio até o worker terminar. Da menor para a maior. */
  versoes: z.array(versaoImagemSchema),
  criadoEm: z.iso.datetime(),
});
export type ImagemAparenciaResposta = z.infer<typeof imagemAparenciaRespostaSchema>;

/** GET /painel/aparencia/imagens: as não excluídas, mais recentes primeiro. */
export const listaImagensAparenciaRespostaSchema = z.object({
  itens: z.array(imagemAparenciaRespostaSchema),
});
export type ListaImagensAparenciaResposta = z.infer<typeof listaImagensAparenciaRespostaSchema>;
