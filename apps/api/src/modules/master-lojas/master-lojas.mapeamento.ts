import { mascararDocumento, type LojaResposta } from '@ecommerce/contratos';
import type { tenants } from '../../infra/banco/schema/index.js';

export type LinhaLoja = typeof tenants.$inferSelect;

/** Toda resposta de loja do Master leva o documento mascarado (o completo tem rota própria). */
export function paraLojaResposta(linha: LinhaLoja): LojaResposta {
  return {
    id: linha.id,
    nome: linha.nome,
    subdominio: linha.subdominio,
    documentoMascarado: mascararDocumento(linha.documento),
    status: linha.status,
    ativadaEm: linha.ativadaEm?.toISOString() ?? null,
    criadaEm: linha.createdAt.toISOString(),
  };
}

/** Escapa % e _ para usar o termo de busca num ILIKE sem curingas do usuário. */
export function escaparLike(termo: string): string {
  return termo.replace(/[\\%_]/g, (caractere) => `\\${caractere}`);
}
