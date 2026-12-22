import { type ContatoLoja, contatoLojaSchema } from '@ecommerce/contratos';
import { z } from 'zod';
import type { ClienteApi } from './api';

/* E-mail de contato da loja (etapa 6, fatia 2b; decisão 0010). */

const CAMINHO = '/painel/loja/contato';

export function lerContatoLoja(api: ClienteApi): Promise<ContatoLoja> {
  return api.requisitar(CAMINHO, contatoLojaSchema);
}

export function salvarContatoLoja(api: ClienteApi, corpo: ContatoLoja): Promise<ContatoLoja> {
  return api.requisitar(CAMINHO, contatoLojaSchema, { metodo: 'PUT', corpo });
}

/** O contrato, com o campo vazio virando `null` (sem contato). */
export const formularioContatoSchema = z.object({
  email: z.preprocess(
    (valor) => (typeof valor === 'string' && valor.trim() === '' ? null : valor),
    contatoLojaSchema.shape.email,
  ),
});
