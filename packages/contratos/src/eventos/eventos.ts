import { z } from 'zod';

/** Teto de eventos por ação, igual ao da página: dá para agir sobre a página inteira de uma vez. */
export const MAX_EVENTOS_POR_ACAO = 50;

/** GET /master/eventos-problema?pagina=&porPagina= */
export const listarEventosProblemaConsultaSchema = z.object({
  pagina: z.coerce.number().int().min(1).default(1),
  porPagina: z.coerce.number().int().min(1).max(MAX_EVENTOS_POR_ACAO).default(20),
});
export type ListarEventosProblemaConsulta = z.infer<typeof listarEventosProblemaConsultaSchema>;

/** Evento do outbox que esgotou as tentativas. Nunca traz os dados do evento nem a mensagem do erro. */
export const eventoProblemaSchema = z.object({
  id: z.string(),
  /** Tipo do evento (ex.: `pedido.criado`), ou `invalido` se nem o tipo dá para ler. */
  tipo: z.string(),
  loja: z.object({ id: z.uuid(), nome: z.string() }).nullable(),
  /** Código do motivo (ex.: `provedor_pagamento:sem_integracao`), ou `desconhecido`. */
  motivo: z.string(),
  tentativas: z.number().int().nonnegative(),
  criadoEm: z.iso.datetime(),
  falhouEm: z.iso.datetime(),
  /** Falso para o evento malformado, que falharia de novo: só dá para descartar. */
  reenviavel: z.boolean(),
});
export type EventoProblema = z.infer<typeof eventoProblemaSchema>;

export const listaEventosProblemaRespostaSchema = z.object({
  itens: z.array(eventoProblemaSchema),
  total: z.number().int().nonnegative(),
  pagina: z.number().int().min(1),
  porPagina: z.number().int().min(1),
});
export type ListaEventosProblemaResposta = z.infer<typeof listaEventosProblemaRespostaSchema>;

/** POST /master/eventos-problema/reenviar e /descartar */
export const acaoEventosEntradaSchema = z.object({
  ids: z
    .array(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/))
    .min(1)
    .max(MAX_EVENTOS_POR_ACAO)
    .refine((ids) => new Set(ids).size === ids.length, 'Evento repetido.'),
});
export type AcaoEventosEntrada = z.infer<typeof acaoEventosEntradaSchema>;

export const acaoEventosRespostaSchema = z.object({
  feitos: z.number().int().nonnegative(),
  /** Já não estavam na lista (outra pessoa agiu, ou o prazo venceu), ou não dá para reenviar. */
  ignorados: z.number().int().nonnegative(),
  /** A fila falhou no meio: continuam na lista. */
  naoProcessados: z.number().int().nonnegative(),
});
export type AcaoEventosResposta = z.infer<typeof acaoEventosRespostaSchema>;
