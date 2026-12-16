import { z } from 'zod';
import type { ContextoRequisicao } from '../contexto/contexto.js';

/** Todo job carrega a loja. */
export const dadosJobDaLojaSchema = z.looseObject({ tenantId: z.uuid() });
export type DadosJobDaLoja = z.infer<typeof dadosJobDaLojaSchema>;

export class JobSemLojaError extends Error {
  constructor() {
    super('Job sem loja válida: rejeitado antes de tocar no banco.');
    this.name = 'JobSemLojaError';
  }
}

/**
 * Executa um job no contexto da loja dele (um run() por job, ator "sistema").
 * Job sem loja falha antes de qualquer acesso ao banco.
 */
export function executarJobDaLoja<T>(
  contexto: ContextoRequisicao,
  dados: unknown,
  idJob: string | null,
  fn: (dados: DadosJobDaLoja) => Promise<T>,
): Promise<T> {
  const resultado = dadosJobDaLojaSchema.safeParse(dados);
  if (!resultado.success) return Promise.reject(new JobSemLojaError());
  return contexto.executar(
    {
      requestId: idJob,
      tenantId: resultado.data.tenantId,
      ator: { tipo: 'sistema', id: null },
      ip: null,
    },
    () => fn(resultado.data),
  );
}
