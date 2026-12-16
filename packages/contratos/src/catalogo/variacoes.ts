import { z } from 'zod';
import { centavosSchema } from './comum.js';

/** Texto que a NF-e usa para produto sem código de barras. */
export const SEM_GTIN = 'SEM GTIN';

function gtinValido(digitos: string): boolean {
  if (![8, 12, 13, 14].includes(digitos.length)) return false;
  const corpo = digitos.slice(0, -1);
  let soma = 0;
  for (let i = 0; i < corpo.length; i++) {
    // Da direita para a esquerda, pesos 3, 1, 3, 1...
    const peso = (corpo.length - i) % 2 === 1 ? 3 : 1;
    soma += Number(corpo[i]) * peso;
  }
  return (10 - (soma % 10)) % 10 === Number(digitos.at(-1));
}

/** GTIN-8, 12, 13 ou 14 com dígito verificador, ou "SEM GTIN". */
export const gtinSchema = z
  .string()
  .trim()
  .transform((valor) => (valor.toUpperCase() === SEM_GTIN ? SEM_GTIN : valor.replace(/\D/g, '')))
  .refine((valor) => valor === SEM_GTIN || gtinValido(valor), {
    message: 'Código de barras (GTIN) inválido.',
  });

/** SKU único por loja: letras, números, ponto, hífen e sublinhado. Sai em maiúsculas. */
export const skuSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9._-]{0,59}$/, {
    message: 'Use até 60 letras, números, ponto, hífen ou sublinhado.',
  });

/** Peso em gramas e dimensões em milímetros (a cotação de frete depende deles). */
export const pesoGSchema = z.int().min(1).max(100_000);
export const dimensaoMmSchema = z.int().min(1).max(3_000);

const camposVariacao = {
  sku: skuSchema,
  precoCentavos: centavosSchema,
  precoPromocionalCentavos: centavosSchema.nullable(),
  /** Opcional e interno: nunca aparece na loja. */
  custoCentavos: centavosSchema.nullable(),
  gtin: gtinSchema.nullable(),
  pesoG: pesoGSchema.nullable(),
  alturaMm: dimensaoMmSchema.nullable(),
  larguraMm: dimensaoMmSchema.nullable(),
  comprimentoMm: dimensaoMmSchema.nullable(),
  ativa: z.boolean(),
};

const promocionalMenorQuePreco = {
  check: (v: { precoCentavos?: number; precoPromocionalCentavos?: number | null }) =>
    v.precoPromocionalCentavos == null ||
    v.precoCentavos === undefined ||
    v.precoPromocionalCentavos < v.precoCentavos,
  mensagem: {
    message: 'O preço promocional deve ser menor que o preço.',
    path: ['precoPromocionalCentavos'],
  },
};

/**
 * Variação na criação do produto. Sem `valorIds` é a variação "Única". Sem `sku`, a API gera.
 * `estoqueInicial` vira a primeira movimentação (entrada).
 */
export const variacaoEntradaSchema = z
  .object({
    ...camposVariacao,
    sku: skuSchema.optional(),
    precoPromocionalCentavos: camposVariacao.precoPromocionalCentavos.optional(),
    custoCentavos: camposVariacao.custoCentavos.optional(),
    gtin: camposVariacao.gtin.optional(),
    pesoG: camposVariacao.pesoG.optional(),
    alturaMm: camposVariacao.alturaMm.optional(),
    larguraMm: camposVariacao.larguraMm.optional(),
    comprimentoMm: camposVariacao.comprimentoMm.optional(),
    ativa: z.boolean().default(true),
    valorIds: z.array(z.uuid()).max(3).default([]),
    estoqueInicial: z.int().min(0).max(1_000_000).default(0),
  })
  .refine(promocionalMenorQuePreco.check, promocionalMenorQuePreco.mensagem);
export type VariacaoEntrada = z.infer<typeof variacaoEntradaSchema>;

/** PATCH /painel/variacoes/:id. A combinação de valores não muda (crie outra variação). */
export const atualizarVariacaoEntradaSchema = z
  .object(camposVariacao)
  .partial()
  .refine(promocionalMenorQuePreco.check, promocionalMenorQuePreco.mensagem);
export type AtualizarVariacaoEntrada = z.infer<typeof atualizarVariacaoEntradaSchema>;

/** Valores herdados por novas variações geradas pela matriz. */
export const padraoVariacaoSchema = z.object({
  precoCentavos: centavosSchema.default(0),
  pesoG: pesoGSchema.nullable().optional(),
  alturaMm: dimensaoMmSchema.nullable().optional(),
  larguraMm: dimensaoMmSchema.nullable().optional(),
  comprimentoMm: dimensaoMmSchema.nullable().optional(),
});

export const MAXIMO_VARIACOES_POR_PRODUTO = 250;

/**
 * POST /painel/produtos/:id/variacoes/matriz: cria as combinações que faltam (as existentes
 * ficam como estão). Ex.: Tamanho [P, M, G] × Cor [Azul, Preto] = 6 variações.
 */
export const gerarMatrizEntradaSchema = z
  .object({
    opcoes: z
      .array(
        z.object({
          opcaoId: z.uuid(),
          valorIds: z.array(z.uuid()).min(1).max(50),
        }),
      )
      .min(1)
      .max(3),
    padrao: padraoVariacaoSchema.default({ precoCentavos: 0 }),
  })
  .refine(
    (entrada) =>
      entrada.opcoes.reduce((total, opcao) => total * opcao.valorIds.length, 1) <=
      MAXIMO_VARIACOES_POR_PRODUTO,
    { message: `No máximo ${MAXIMO_VARIACOES_POR_PRODUTO} variações por produto.` },
  )
  .refine(
    (entrada) => new Set(entrada.opcoes.map((o) => o.opcaoId)).size === entrada.opcoes.length,
    {
      message: 'Cada opção aparece uma vez.',
    },
  );
export type GerarMatrizEntrada = z.infer<typeof gerarMatrizEntradaSchema>;

/** PATCH /painel/produtos/variacoes/massa: preço e saldo de várias variações de uma vez. */
export const edicaoMassaVariacoesEntradaSchema = z.object({
  itens: z
    .array(
      z
        .object({
          variacaoId: z.uuid(),
          precoCentavos: centavosSchema.optional(),
          precoPromocionalCentavos: centavosSchema.nullable().optional(),
          /** Saldo absoluto: repetir a mesma edição não gera nova movimentação. */
          disponivel: z.int().min(0).max(1_000_000).optional(),
        })
        .refine(
          (item) =>
            item.precoCentavos !== undefined ||
            item.precoPromocionalCentavos !== undefined ||
            item.disponivel !== undefined,
          { message: 'Informe preço, preço promocional ou saldo.' },
        )
        .refine(promocionalMenorQuePreco.check, promocionalMenorQuePreco.mensagem),
    )
    .min(1)
    .max(500),
});
export type EdicaoMassaVariacoesEntrada = z.infer<typeof edicaoMassaVariacoesEntradaSchema>;

export const valorDaVariacaoSchema = z.object({
  opcaoId: z.uuid(),
  opcao: z.string(),
  valorId: z.uuid(),
  valor: z.string(),
});
export type ValorDaVariacao = z.infer<typeof valorDaVariacaoSchema>;

export const variacaoPainelRespostaSchema = z.object({
  id: z.uuid(),
  produtoId: z.uuid(),
  ...camposVariacao,
  sku: z.string(),
  gtin: z.string().nullable(),
  valores: z.array(valorDaVariacaoSchema),
  estoque: z.object({ disponivel: z.int(), reservado: z.int() }),
});
export type VariacaoPainelResposta = z.infer<typeof variacaoPainelRespostaSchema>;

/**
 * Na loja: sem custo e sem saldo exato (só se há estoque). Lista de campos permitidos: um campo
 * interno novo no painel não vaza para a loja sem decisão explícita.
 */
export const variacaoLojaRespostaSchema = variacaoPainelRespostaSchema
  .pick({
    id: true,
    produtoId: true,
    sku: true,
    precoCentavos: true,
    precoPromocionalCentavos: true,
    gtin: true,
    pesoG: true,
    alturaMm: true,
    larguraMm: true,
    comprimentoMm: true,
    valores: true,
  })
  .extend({ emEstoque: z.boolean() });
export type VariacaoLojaResposta = z.infer<typeof variacaoLojaRespostaSchema>;

/** Preço que vale agora: o promocional, quando houver. */
export function precoEfetivo(v: {
  precoCentavos: number;
  precoPromocionalCentavos: number | null;
}): number {
  return v.precoPromocionalCentavos ?? v.precoCentavos;
}

/** O que impede publicar o produto (seção "Decisões" de docs/modulos/produtos.md). */
export const pendenciaPublicacaoSchema = z.enum(['variacao_ativa', 'preco', 'peso', 'dimensoes']);
export type PendenciaPublicacao = z.infer<typeof pendenciaPublicacaoSchema>;

/**
 * Para publicar, toda variação ativa precisa de preço, peso e as três dimensões, e deve haver
 * pelo menos uma variação ativa.
 */
export function pendenciasPublicacao(
  variacoes: ReadonlyArray<
    Pick<
      VariacaoPainelResposta,
      'ativa' | 'precoCentavos' | 'pesoG' | 'alturaMm' | 'larguraMm' | 'comprimentoMm'
    >
  >,
): PendenciaPublicacao[] {
  const ativas = variacoes.filter((v) => v.ativa);
  if (ativas.length === 0) return ['variacao_ativa'];
  const pendencias = new Set<PendenciaPublicacao>();
  for (const v of ativas) {
    if (v.precoCentavos <= 0) pendencias.add('preco');
    if (!v.pesoG) pendencias.add('peso');
    if (!v.alturaMm || !v.larguraMm || !v.comprimentoMm) pendencias.add('dimensoes');
  }
  return [...pendencias];
}
