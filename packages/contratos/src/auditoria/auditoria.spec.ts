import { describe, expect, it } from 'vitest';
import { ACOES_HISTORICO_LOJA, listarAuditoriaConsultaSchema } from './auditoria.js';

describe('histórico da loja', () => {
  it('ações sem repetição', () => {
    expect(new Set(ACOES_HISTORICO_LOJA).size).toBe(ACOES_HISTORICO_LOJA.length);
  });

  it('consulta: página e filtro por autor', () => {
    expect(listarAuditoriaConsultaSchema.parse({})).toEqual({ pagina: 1, porPagina: 20 });
    expect(listarAuditoriaConsultaSchema.parse({ pagina: '2', autor: 'sistema' })).toMatchObject({
      pagina: 2,
      autor: 'sistema',
    });
    expect(listarAuditoriaConsultaSchema.safeParse({ autor: 'equipe' }).success).toBe(false);
  });
});
