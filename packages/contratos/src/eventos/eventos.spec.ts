import { describe, expect, it } from 'vitest';
import {
  acaoEventosEntradaSchema,
  listarEventosProblemaConsultaSchema,
  MAX_EVENTOS_POR_ACAO,
} from './eventos.js';

const ids = (quantos: number) => Array.from({ length: quantos }, (_, i) => `evento-${i}`);
const aceita = (lista: string[]) => acaoEventosEntradaSchema.safeParse({ ids: lista }).success;

describe('ações sobre os eventos com problema', () => {
  it('aceita de 1 a 50 ids', () => {
    expect(aceita([])).toBe(false);
    expect(aceita(ids(1))).toBe(true);
    expect(aceita(ids(MAX_EVENTOS_POR_ACAO))).toBe(true);
    expect(aceita(ids(MAX_EVENTOS_POR_ACAO + 1))).toBe(false);
  });

  it('recusa id repetido e id que não cabe numa chave', () => {
    expect(aceita(['a', 'b', 'a'])).toBe(false);
    for (const id of ['', 'a:b', 'a b', 'a'.repeat(65)]) expect(aceita([id])).toBe(false);
  });
});

describe('lista de eventos com problema', () => {
  it('padrão de 20 por página, até 50', () => {
    expect(listarEventosProblemaConsultaSchema.parse({})).toEqual({ pagina: 1, porPagina: 20 });
    expect(listarEventosProblemaConsultaSchema.safeParse({ porPagina: '50' }).success).toBe(true);
    expect(listarEventosProblemaConsultaSchema.safeParse({ porPagina: '51' }).success).toBe(false);
  });
});
