import type { VariacaoLojaResposta } from '@ecommerce/contratos';
import type { ValorGrade } from '@ecommerce/ui';

export interface OpcaoGrade {
  opcaoId: string;
  nome: string;
  valores: ValorGrade[];
}

/**
 * Opções do produto (tamanho, cor...) a partir das variações, na ordem em que aparecem. Um valor
 * fica esgotado quando nenhuma variação com ele tem estoque.
 */
export function opcoesDaGrade(variacoes: VariacaoLojaResposta[]): OpcaoGrade[] {
  const opcoes = new Map<string, { nome: string; valores: Map<string, ValorGrade> }>();
  for (const variacao of variacoes) {
    for (const valor of variacao.valores) {
      let opcao = opcoes.get(valor.opcaoId);
      if (!opcao) {
        opcao = { nome: valor.opcao, valores: new Map() };
        opcoes.set(valor.opcaoId, opcao);
      }
      const existente = opcao.valores.get(valor.valorId);
      if (existente) {
        existente.esgotado = existente.esgotado && !variacao.emEstoque;
      } else {
        opcao.valores.set(valor.valorId, {
          id: valor.valorId,
          rotulo: valor.valor,
          esgotado: !variacao.emEstoque,
        });
      }
    }
  }
  return [...opcoes].map(([opcaoId, { nome, valores }]) => ({
    opcaoId,
    nome,
    valores: [...valores.values()],
  }));
}

/** Variação de menor preço efetivo entre as que têm estoque (ou entre todas, se nenhuma tem). */
export function variacaoEmDestaque(variacoes: VariacaoLojaResposta[]): VariacaoLojaResposta | null {
  const efetivo = (v: VariacaoLojaResposta) =>
    v.precoPromocionalCentavos !== null && v.precoPromocionalCentavos < v.precoCentavos
      ? v.precoPromocionalCentavos
      : v.precoCentavos;
  const candidatas = variacoes.some((v) => v.emEstoque)
    ? variacoes.filter((v) => v.emEstoque)
    : variacoes;
  return candidatas.reduce<VariacaoLojaResposta | null>(
    (melhor, v) => (melhor === null || efetivo(v) < efetivo(melhor) ? v : melhor),
    null,
  );
}

/**
 * Variação escolhida na grade: a que tem exatamente um valor selecionado para cada opção dela.
 * Produto sem opções tem uma variação só. Seleção incompleta ou combinação inexistente: null.
 */
export function variacaoDaSelecao(
  variacoes: VariacaoLojaResposta[],
  selecao: ReadonlyMap<string, string>,
): VariacaoLojaResposta | null {
  if (variacoes.length === 1 && variacoes[0]!.valores.length === 0) return variacoes[0]!;
  return (
    variacoes.find(
      (v) =>
        v.valores.length > 0 &&
        v.valores.every((valor) => selecao.get(valor.opcaoId) === valor.valorId),
    ) ?? null
  );
}
