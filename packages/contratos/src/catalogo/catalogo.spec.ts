import { describe, expect, it } from 'vitest';
import {
  cfopSchema,
  criarProdutoEntradaSchema,
  edicaoMassaVariacoesEntradaSchema,
  gerarMatrizEntradaSchema,
  gerarSlug,
  gtinSchema,
  ncmSchema,
  pendenciasFiscais,
  pendenciasPublicacao,
  precoEfetivo,
  produtoLojaRespostaSchema,
  produtoPainelRespostaSchema,
  SEM_GTIN,
  skuSchema,
  srcsetDaImagem,
  variacaoEntradaSchema,
  type ProdutoPainelResposta,
} from './index.js';

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('gerarSlug', () => {
  it.each([
    ['Calça Jeans Básica', 'calca-jeans-basica'],
    ['  Camiseta   100% Algodão! ', 'camiseta-100-algodao'],
    ['Ação & Reação', 'acao-reacao'],
  ])('%s → %s', (texto, slug) => {
    expect(gerarSlug(texto)).toBe(slug);
  });

  it('não termina com hífen depois de cortar', () => {
    expect(gerarSlug(`${'a'.repeat(99)} b`)).not.toMatch(/-$/);
  });
});

describe('campos fiscais', () => {
  it('NCM aceita pontuação e sai só com dígitos', () => {
    expect(ncmSchema.parse('6109.10.00')).toBe('61091000');
    expect(ncmSchema.safeParse('6109').success).toBe(false);
  });

  it('CFOP tem 4 dígitos começando de 1 a 7', () => {
    expect(cfopSchema.parse('5.102')).toBe('5102');
    expect(cfopSchema.safeParse('9102').success).toBe(false);
  });

  it('lista o que falta para emitir a nota (CEST não entra)', () => {
    expect(
      pendenciasFiscais({ ncm: null, origem: '0', cfopPadrao: null, cstCsosn: '102' }),
    ).toEqual(['ncm', 'cfop']);
    expect(
      pendenciasFiscais({ ncm: '61091000', origem: '0', cfopPadrao: '5102', cstCsosn: '102' }),
    ).toEqual([]);
  });
});

describe('variação', () => {
  it.each(['7891234567895', '96385074', '036000291452', '17891234567892'])(
    'GTIN %s é válido',
    (gtin) => {
      expect(gtinSchema.safeParse(gtin).success).toBe(true);
    },
  );

  it('recusa GTIN com dígito verificador errado e aceita "sem gtin"', () => {
    expect(gtinSchema.safeParse('7891234567890').success).toBe(false);
    expect(gtinSchema.parse('sem gtin')).toBe(SEM_GTIN);
  });

  it('SKU sai em maiúsculas', () => {
    expect(skuSchema.parse('cal-jea-p')).toBe('CAL-JEA-P');
    expect(skuSchema.safeParse('com espaço').success).toBe(false);
  });

  it('preço promocional precisa ser menor que o preço', () => {
    expect(
      variacaoEntradaSchema.safeParse({ precoCentavos: 1000, precoPromocionalCentavos: 1000 })
        .success,
    ).toBe(false);
    expect(
      variacaoEntradaSchema.safeParse({ precoCentavos: 1000, precoPromocionalCentavos: 900 })
        .success,
    ).toBe(true);
  });

  it('preço efetivo é o promocional, quando houver', () => {
    expect(precoEfetivo({ precoCentavos: 1000, precoPromocionalCentavos: 800 })).toBe(800);
    expect(precoEfetivo({ precoCentavos: 1000, precoPromocionalCentavos: null })).toBe(1000);
  });
});

describe('produto', () => {
  it('sem variações e sem status, entra em rascunho com lista vazia (a API cria a "Única")', () => {
    const entrada = criarProdutoEntradaSchema.parse({ nome: 'Camiseta Lisa' });
    expect(entrada.status).toBe('rascunho');
    expect(entrada.variacoes).toEqual([]);
    expect(entrada.categoriaIds).toEqual([]);
  });

  it('não aceita criar produto já arquivado', () => {
    expect(
      criarProdutoEntradaSchema.safeParse({ nome: 'Camiseta', status: 'arquivado' }).success,
    ).toBe(false);
  });

  it('matriz limita a 250 combinações e não repete opção', () => {
    const valores = (n: number) => Array.from({ length: n }, (_, i) => U(100 + i));
    expect(
      gerarMatrizEntradaSchema.safeParse({
        opcoes: [
          { opcaoId: U(1), valorIds: valores(20) },
          { opcaoId: U(2), valorIds: valores(13) },
        ],
      }).success,
    ).toBe(false);
    expect(
      gerarMatrizEntradaSchema.safeParse({
        opcoes: [
          { opcaoId: U(1), valorIds: [U(10)] },
          { opcaoId: U(1), valorIds: [U(11)] },
        ],
      }).success,
    ).toBe(false);
  });

  it('edição em massa exige ao menos um campo por item', () => {
    expect(
      edicaoMassaVariacoesEntradaSchema.safeParse({ itens: [{ variacaoId: U(1) }] }).success,
    ).toBe(false);
    expect(
      edicaoMassaVariacoesEntradaSchema.safeParse({ itens: [{ variacaoId: U(1), disponivel: 3 }] })
        .success,
    ).toBe(true);
  });
});

describe('pendências de publicação', () => {
  const completa = {
    ativa: true,
    precoCentavos: 5990,
    pesoG: 300,
    alturaMm: 30,
    larguraMm: 250,
    comprimentoMm: 300,
  };

  it('variação completa publica', () => {
    expect(pendenciasPublicacao([completa])).toEqual([]);
  });

  it('sem peso ou dimensões não publica', () => {
    expect(pendenciasPublicacao([{ ...completa, pesoG: null, larguraMm: null }]).sort()).toEqual([
      'dimensoes',
      'peso',
    ]);
  });

  it('precisa de ao menos uma variação ativa; as inativas não contam', () => {
    expect(pendenciasPublicacao([{ ...completa, ativa: false }])).toEqual(['variacao_ativa']);
    expect(pendenciasPublicacao([completa, { ...completa, ativa: false, pesoG: null }])).toEqual(
      [],
    );
  });
});

describe('resposta da loja', () => {
  const produto: ProdutoPainelResposta = {
    id: U(1),
    nome: 'Calça Jeans',
    slug: 'calca-jeans',
    descricao: null,
    marca: 'Aurora',
    status: 'ativo',
    categoriaIds: [],
    variacoes: [
      {
        id: U(2),
        produtoId: U(1),
        sku: 'CAL-P',
        precoCentavos: 15990,
        precoPromocionalCentavos: null,
        custoCentavos: 7000,
        gtin: null,
        pesoG: 500,
        alturaMm: 50,
        larguraMm: 300,
        comprimentoMm: 400,
        ativa: true,
        valores: [],
        estoque: { disponivel: 3, reservado: 1 },
      },
    ],
    imagens: [
      {
        id: U(3),
        status: 'pronta',
        ordem: 0,
        textoAlternativo: null,
        opcaoValorId: null,
        versoes: [{ largura: 320, url: 'https://img.exemplo/a-320.webp' }],
      },
    ],
    precoAPartirDeCentavos: 15990,
    pendenciasFiscais: ['ncm'],
    pendenciasPublicacao: [],
    criadoEm: '2026-12-15T12:00:00.000Z',
    atualizadoEm: '2026-12-15T12:00:00.000Z',
    ncm: null,
    cest: null,
    origem: '0',
    unidade: 'UN',
    cfopPadrao: '5102',
    cstCsosn: '102',
  };

  it('o painel valida o produto completo', () => {
    expect(produtoPainelRespostaSchema.safeParse(produto).success).toBe(true);
  });

  it('nunca leva custo, saldo exato, campos fiscais ou pendências', () => {
    const loja = produtoLojaRespostaSchema.parse({
      ...produto,
      variacoes: produto.variacoes.map((v) => ({ ...v, emEstoque: v.estoque.disponivel > 0 })),
    });
    const json = JSON.stringify(loja);
    for (const chave of ['custo', 'estoque"', 'reservado', 'ncm', 'cfop', 'pendencias', 'status']) {
      expect(json).not.toContain(chave);
    }
    expect(loja.variacoes[0]?.emEstoque).toBe(true);
  });
});

describe('srcsetDaImagem', () => {
  it('monta o srcset com as larguras', () => {
    expect(
      srcsetDaImagem({
        versoes: [
          { largura: 320, url: 'https://img.exemplo/a-320.webp' },
          { largura: 800, url: 'https://img.exemplo/a-800.webp' },
        ],
      }),
    ).toBe('https://img.exemplo/a-320.webp 320w, https://img.exemplo/a-800.webp 800w');
  });
});
