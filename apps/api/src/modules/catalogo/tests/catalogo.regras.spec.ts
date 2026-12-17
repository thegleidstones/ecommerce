import { describe, expect, it } from 'vitest';
import {
  CaminhoInvalidoError,
  caminhoDerivada,
  caminhoDerivadaLoja,
  caminhoOriginal,
  caminhoOriginalLoja,
  versoesPublicas,
} from '../../../infra/armazenamento/caminhos.js';
import { assinatura, combinacoes, escaparLike, skuLivre, slugLivre } from '../catalogo.regras.js';
import { tipoPelosBytes } from '../../../infra/armazenamento/imagens.regras.js';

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

  it('imagem da aparência: original privado e derivada pública, sob a pasta da loja', () => {
    const loja = { tenantId: LOJA, imagemId: IMAGEM, versao: 3 };
    expect(caminhoOriginalLoja(loja)).toBe(`originais/lojas/${LOJA}/aparencia/${IMAGEM}-v3`);
    expect(caminhoDerivadaLoja(loja, 320)).toBe(
      `publico/lojas/${LOJA}/aparencia/${IMAGEM}-v3-320.webp`,
    );
    expect(() => caminhoOriginalLoja({ ...loja, tenantId: '../outra' })).toThrow(
      CaminhoInvalidoError,
    );
    expect(() => caminhoOriginalLoja({ ...loja, imagemId: `${IMAGEM}/x` })).toThrow(
      CaminhoInvalidoError,
    );
    expect(() => caminhoOriginalLoja({ ...loja, versao: 1.5 })).toThrow(CaminhoInvalidoError);
  });
});

describe('tipo da imagem pelos bytes', () => {
  const bytes = (...valores: number[]) => Uint8Array.from(valores);
  const texto = (s: string) => new TextEncoder().encode(s);

  it('reconhece JPEG, PNG e WebP', () => {
    expect(tipoPelosBytes(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe('image/jpeg');
    expect(tipoPelosBytes(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0))).toBe(
      'image/png',
    );
    expect(tipoPelosBytes(texto('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
  });

  it('recusa SVG, GIF, RIFF que não é WebP e arquivos curtos', () => {
    expect(tipoPelosBytes(texto('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(tipoPelosBytes(texto('GIF89a'))).toBeNull();
    expect(tipoPelosBytes(texto('RIFF\0\0\0\0WAVEfmt '))).toBeNull();
    expect(tipoPelosBytes(bytes(0xff, 0xd8))).toBeNull();
    expect(tipoPelosBytes(bytes())).toBeNull();
  });
});
