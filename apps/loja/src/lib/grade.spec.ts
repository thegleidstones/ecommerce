import type { VariacaoLojaResposta } from '@ecommerce/contratos';
import { describe, expect, it } from 'vitest';
import { opcoesDaGrade, variacaoDaSelecao, variacaoEmDestaque } from './grade';

const TAM = '00000000-0000-4000-8000-000000000001';
const COR = '00000000-0000-4000-8000-000000000002';

function variacao(
  id: string,
  valores: [string, string, string][],
  emEstoque: boolean,
  precoCentavos = 10000,
  precoPromocionalCentavos: number | null = null,
): VariacaoLojaResposta {
  return {
    id,
    produtoId: 'p',
    sku: id,
    precoCentavos,
    precoPromocionalCentavos,
    gtin: null,
    pesoG: null,
    alturaMm: null,
    larguraMm: null,
    comprimentoMm: null,
    emEstoque,
    valores: valores.map(([opcaoId, valorId, valor]) => ({
      opcaoId,
      opcao: opcaoId === TAM ? 'Tamanho' : 'Cor',
      valorId,
      valor,
    })),
  };
}

describe('grade do produto', () => {
  const variacoes = [
    variacao(
      'a',
      [
        [TAM, 'p', 'P'],
        [COR, 'az', 'Azul'],
      ],
      false,
    ),
    variacao(
      'b',
      [
        [TAM, 'm', 'M'],
        [COR, 'az', 'Azul'],
      ],
      true,
      12000,
      9000,
    ),
    variacao(
      'c',
      [
        [TAM, 'p', 'P'],
        [COR, 'vm', 'Vermelho'],
      ],
      false,
    ),
  ];

  it('agrupa por opção e marca esgotado só o valor sem nenhuma variação com estoque', () => {
    expect(opcoesDaGrade(variacoes)).toEqual([
      {
        opcaoId: TAM,
        nome: 'Tamanho',
        valores: [
          { id: 'p', rotulo: 'P', esgotado: true },
          { id: 'm', rotulo: 'M', esgotado: false },
        ],
      },
      {
        opcaoId: COR,
        nome: 'Cor',
        valores: [
          { id: 'az', rotulo: 'Azul', esgotado: false },
          { id: 'vm', rotulo: 'Vermelho', esgotado: true },
        ],
      },
    ]);
  });

  it('destaca a variação mais barata com estoque (preço promocional conta)', () => {
    expect(variacaoEmDestaque(variacoes)?.id).toBe('b');
    expect(variacaoEmDestaque(variacoes.filter((v) => !v.emEstoque))?.id).toBe('a');
    expect(variacaoEmDestaque([])).toBeNull();
  });

  it('acha a variação pela combinação escolhida; incompleta ou inexistente: null', () => {
    const selecao = (pares: [string, string][]) => new Map(pares);
    expect(
      variacaoDaSelecao(
        variacoes,
        selecao([
          [TAM, 'm'],
          [COR, 'az'],
        ]),
      )?.id,
    ).toBe('b');
    expect(variacaoDaSelecao(variacoes, selecao([[TAM, 'm']]))).toBeNull();
    expect(
      variacaoDaSelecao(
        variacoes,
        selecao([
          [TAM, 'm'],
          [COR, 'vm'],
        ]),
      ),
    ).toBeNull();
    expect(variacaoDaSelecao(variacoes, selecao([]))).toBeNull();
  });

  it('produto sem opções: a única variação, sem precisar escolher', () => {
    const unica = variacao('u', [], true);
    expect(variacaoDaSelecao([unica], new Map())?.id).toBe('u');
  });
});
