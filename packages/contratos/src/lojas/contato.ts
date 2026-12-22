import { z } from 'zod';
import { emailSchema } from '../auth/auth.js';

/**
 * GET e PUT /painel/loja/contato (etapa 6, fatia 2b; decisão 0010): e-mail público da loja, que
 * aparece no site e recebe as respostas dos e-mails do pedido. `null`: sem contato.
 * Fica fora de lojas.ts porque auth.ts importa de lá.
 */
export const contatoLojaSchema = z.strictObject({ email: emailSchema.nullable() });
export type ContatoLoja = z.infer<typeof contatoLojaSchema>;
