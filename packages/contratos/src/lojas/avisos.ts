import { z } from 'zod';

/**
 * GET e PUT /painel/conta/avisos (etapa 6, fatia 4c; decisão 0010): avisos por e-mail que a própria
 * pessoa pode desligar, na loja escolhida. Os avisos de problema sempre saem.
 */
export const avisosContaSchema = z.strictObject({ pedidoPago: z.boolean() });
export type AvisosConta = z.infer<typeof avisosContaSchema>;
