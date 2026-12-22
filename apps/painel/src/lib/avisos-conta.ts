import { type AvisosConta, avisosContaSchema } from '@ecommerce/contratos';
import type { ClienteApi } from './api';

/* Avisos por e-mail da própria pessoa, na loja (etapa 6, fatia 4c; decisão 0010). */

const CAMINHO = '/painel/conta/avisos';

export function lerAvisosConta(api: ClienteApi): Promise<AvisosConta> {
  return api.requisitar(CAMINHO, avisosContaSchema);
}

export function salvarAvisosConta(api: ClienteApi, corpo: AvisosConta): Promise<AvisosConta> {
  return api.requisitar(CAMINHO, avisosContaSchema, { metodo: 'PUT', corpo });
}
