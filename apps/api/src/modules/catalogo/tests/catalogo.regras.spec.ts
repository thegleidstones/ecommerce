import { describe, expect, it } from 'vitest';
import {
  CaminhoInvalidoError,
  caminhoDerivada,
  caminhoOriginal,
  versoesPublicas,
} from '../../../infra/armazenamento/caminhos.js';
import { assinatura, combinacoes, escaparLike, skuLivre, slugLivre } from '../catalogo.regras.js';

const LOJA = '11111111-1111-4111-8111-111111111111';
const PRODUTO = '22222222-2222-4222-8222-222222222222';
const IMAGEM = '33333333-3333-4333-8333-333333333333';

describe('regras do catálogo', () => {
  it('slugLivre acrescenta sufixo numérico', () => {
    expect(slugLivre('calca', new Set())).toBe('calca');
    expect(slugLivre('calca', new Set(['calca', 'calca-2']))).toBe('calca-3');
    expect(slugLivre('', new Set())).toBe('produto');
  });

  it('assinatura independe da ordem dos valores', () => {
    expect(assinatura(['b', 'a'])).toBe(assinatura(['a', 'b']));
    expect(assinatura([])).toBe('');
  });

  it('skuLivre usa slug e valores, sem acento, e evita repetidos', () => {
    expect(skuLivre('calca-jeans', ['P', 'Azul Marinho'], new Set())).toBe(
      'CALCAJEANS-P-AZULMARINH',
    );
    expect(skuLivre('calca-jeans', [], new Set(['CALCAJEANS']))).toBe('CALCAJEANS-2');
  });

  it('combinacoes é o produto cartesiano', () => {
    expect(combinacoes([['P', 'M'], ['Azul']])).toEqual([
      ['P', 'Azul'],
      ['M', 'Azul'],
    ]);
  });

  it('escaparLike neutraliza curingas', () => {
    expect(escaparLike('50%_a\\b')).toBe('50\\%\\_a\\\\b');
  });
});

describe('caminhos do armazenamento', () => {
  const ref = { tenantId: LOJA, produtoId: PRODUTO, imagemId: IMAGEM, versao: 2 };

  it('original fica fora de publico/ e derivadas dentro, sempre com a loja', () => {
    expect(caminhoOriginal(ref)).toBe(`originais/lojas/${LOJA}/produtos/${PRODUTO}/${IMAGEM}-v2`);
    expect(caminhoDerivada(ref, 800)).toBe(
      `publico/lojas/${LOJA}/produtos/${PRODUTO}/${IMAGEM}-v2-800.webp`,
    );
  });

  it('recusa segmentos que não são UUID ou versão inválida', () => {
    expect(() => caminhoOriginal({ ...ref, tenantId: '../outra' })).toThrow(CaminhoInvalidoError);
    expect(() => caminhoOriginal({ ...ref, imagemId: `${IMAGEM}/x` })).toThrow(
      CaminhoInvalidoError,
    );
    expect(() => caminhoOriginal({ ...ref, versao: 0 })).toThrow(CaminhoInvalidoError);
  });

  it('versões públicas ordenadas, só larguras conhecidas e nada sem base', () => {
    expect(versoesPublicas(undefined, ref, [320])).toEqual([]);
    expect(
      versoesPublicas('https://img.exemplo/', ref, [1600, 320, 999]).map((v) => v.largura),
    ).toEqual([320, 1600]);
  });
});
