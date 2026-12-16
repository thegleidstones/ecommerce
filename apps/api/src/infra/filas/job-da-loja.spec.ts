import { describe, expect, it, vi } from 'vitest';
import { ContextoRequisicao } from '../contexto/contexto.js';
import { executarJobDaLoja, JobSemLojaError } from './job-da-loja.js';

// Item 4 da seção 5: todo job carrega a loja; sem loja, falha antes de tocar no banco.
const LOJA = '0b000000-0000-4000-8000-00000000000b';

describe('executarJobDaLoja', () => {
  const contexto = new ContextoRequisicao();

  it.each([{}, { tenantId: '' }, { tenantId: 'loja-b' }, null, 'texto'])(
    'rejeita job sem loja válida (%j) sem chamar o trabalho',
    async (dados) => {
      const trabalho = vi.fn();
      await expect(executarJobDaLoja(contexto, dados, 'job-1', trabalho)).rejects.toBeInstanceOf(
        JobSemLojaError,
      );
      expect(trabalho).not.toHaveBeenCalled();
    },
  );

  it('roda o trabalho no contexto da loja do job, como sistema', async () => {
    const visto = await executarJobDaLoja(contexto, { tenantId: LOJA, pedido: 7 }, 'job-2', () =>
      Promise.resolve(contexto.atual()),
    );
    expect(visto).toMatchObject({ tenantId: LOJA, requestId: 'job-2', ator: { tipo: 'sistema' } });
    expect(contexto.atual()).toBeUndefined();
  });
});
