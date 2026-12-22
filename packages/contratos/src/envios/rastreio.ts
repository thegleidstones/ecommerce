import { z } from 'zod';

/*
 * Rastreio do envio (etapa 5, fatia 8e; decisão 0009). Arquivo à parte de `envios.ts`: o pedido do
 * comprador usa o envio, e `envios.ts` já depende do checkout (seria um ciclo).
 */

/** Código de rastreio: só o que cabe num identificador (vai na URL do rastreio). */
export const codigoRastreioSchema = z.string().regex(/^[A-Za-z0-9-]{1,64}$/);

/**
 * Página pública de rastreio do código. Montada por nós: a URL que o provedor manda no webhook
 * nunca é usada. null com um código fora do formato.
 */
export function urlRastreio(codigo: string): string | null {
  return codigoRastreioSchema.safeParse(codigo).success
    ? `https://www.melhorrastreio.com.br/rastreio/${codigo}`
    : null;
}

/**
 * Envio visto por quem comprou, só a partir da postagem: sem nome, endereço, protocolo ou id. Os
 * códigos podem chegar até 1 dia útil depois da postagem (lista vazia até lá).
 */
export const envioCompradorSchema = z.object({
  situacao: z.enum(['postado', 'entregue', 'nao_entregue']),
  transportadora: z.string().nullable(),
  rastreios: z.array(
    z.object({ codigo: codigoRastreioSchema, url: z.url({ protocol: /^https$/ }) }),
  ),
});
export type EnvioComprador = z.infer<typeof envioCompradorSchema>;
