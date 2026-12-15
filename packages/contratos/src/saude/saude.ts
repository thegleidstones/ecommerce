import { z } from 'zod';

/** Serviços que expõem health checks (a mesma imagem roda como API ou worker). */
export const servicoSchema = z.enum(['api', 'worker']);
export type Servico = z.infer<typeof servicoSchema>;

/** Resposta de GET /saude/vivo: o processo está de pé (não checa dependências). */
export const saudeVivoRespostaSchema = z.object({
  status: z.literal('ok'),
  servico: servicoSchema,
  versao: z.string().min(1),
});
export type SaudeVivoResposta = z.infer<typeof saudeVivoRespostaSchema>;

/** Estado de uma dependência. Nunca inclui mensagens de erro, endereços ou segredos. */
export const estadoDependenciaSchema = z.object({
  status: z.enum(['ok', 'falha']),
  latenciaMs: z.number().nonnegative(),
});
export type EstadoDependencia = z.infer<typeof estadoDependenciaSchema>;

/**
 * Resposta de GET /saude/pronto: o serviço pode receber tráfego.
 * HTTP 200 quando status = "ok"; HTTP 503 quando "falha" (dependência fora ou encerrando).
 */
export const saudeProntoRespostaSchema = z.object({
  status: z.enum(['ok', 'falha']),
  servico: servicoSchema,
  versao: z.string().min(1),
  encerrando: z.boolean(),
  dependencias: z.object({
    postgres: estadoDependenciaSchema,
    redis: estadoDependenciaSchema,
  }),
});
export type SaudeProntoResposta = z.infer<typeof saudeProntoRespostaSchema>;
