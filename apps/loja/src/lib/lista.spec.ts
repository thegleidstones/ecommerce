import { describe, expect, it } from 'vitest';
import { montarConsulta } from './consulta';
import { consultaDaUrl, linkDaLista } from './lista';

describe('lista de produtos', () => {
  it('lê ordem e página da URL e cai no padrão com valor inválido', () => {
    expect(consultaDaUrl({ ordem: 'menor_preco', pagina: '3' })).toEqual({
      ordem: 'menor_preco',
      pagina: 3,
    });
    expect(consultaDaUrl({ ordem: 'x', pagina: '-1' })).toEqual({ ordem: 'recentes', pagina: 1 });
    expect(consultaDaUrl({ pagina: '999999' })).toEqual({ ordem: 'recentes', pagina: 1 });
    expect(consultaDaUrl({ ordem: ['maior_preco', 'x'] }).ordem).toBe('maior_preco');
  });

  it('monta links sem os valores padrão', () => {
    expect(linkDaLista('/c/vestidos', 'recentes', 1)).toBe('/c/vestidos');
    expect(linkDaLista('/c/vestidos', 'maior_preco', 2)).toBe(
      '/c/vestidos?ordem=maior_preco&pagina=2',
    );
  });

  it('codifica a query como vai ser assinada (espaço vira %20)', () => {
    expect(montarConsulta({ categoria: 'a b', pagina: 2, ordem: undefined })).toBe(
      '?categoria=a%20b&pagina=2',
    );
    expect(montarConsulta(undefined)).toBe('');
  });
});
