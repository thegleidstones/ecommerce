'use server';

import {
  adicionarItemCarrinhoSchema,
  alterarItemCarrinhoSchema,
  slugSchema,
} from '@ecommerce/contratos';
import { redirect } from 'next/navigation';
import {
  adicionarAoCarrinho,
  alterarNoCarrinho,
  exigirLoja,
  obterProduto,
  removerDoCarrinho,
} from '../../../lib/api-vitrine';
import { garantirTokenDoCarrinho, tokenDoCarrinho } from '../../../lib/carrinho';
import { variacaoDaSelecao } from '../../../lib/grade';
import type { ErroCarrinho } from './erros';

/*
 * Server Actions do carrinho (etapa 4a, fatia 5). Funcionam sem JavaScript (formulário comum). O
 * Next só aceita a chamada com Origin igual ao Host (CSRF). Nada do formulário é confiado: a
 * variação sai da grade do produto relido da API, e a loja, do Host.
 */

const PREFIXO_OPCAO = 'opcao-';
const variacaoIdSchema = adicionarItemCarrinhoSchema.shape.variacaoId;

function erroDoStatus(status: number): ErroCarrinho {
  if (status === 429) return 'limite';
  if (status === 409) return 'nao_adicionado';
  if (status === 404) return 'indisponivel';
  return 'invalido';
}

function texto(formulario: FormData, campo: string): string | null {
  const valor = formulario.get(campo);
  return typeof valor === 'string' ? valor : null;
}

/** Formulário da página do produto: slug, uma escolha por opção da grade e a quantidade. */
export async function adicionarAoCarrinhoAcao(formulario: FormData): Promise<void> {
  const slug = slugSchema.safeParse(texto(formulario, 'produto'));
  if (!slug.success) redirect('/');
  const contexto = await exigirLoja();
  const resposta = await obterProduto(contexto, slug.data);
  if (!resposta || resposta.tipo !== 'produto') redirect('/');
  const produto = resposta.produto;
  const voltar: (erro: ErroCarrinho) => never = (erro) =>
    redirect(`/p/${produto.slug}?erro=${erro}`);

  const selecao = new Map<string, string>();
  for (const [campo, valor] of formulario.entries()) {
    if (campo.startsWith(PREFIXO_OPCAO) && typeof valor === 'string') {
      selecao.set(campo.slice(PREFIXO_OPCAO.length), valor);
    }
  }
  const variacao = variacaoDaSelecao(produto.variacoes, selecao);
  if (!variacao) voltar('escolha');
  if (!variacao.emEstoque) voltar('esgotado');

  const quantidade = Number(texto(formulario, 'quantidade') ?? '1');
  const entrada = adicionarItemCarrinhoSchema.safeParse({ variacaoId: variacao.id, quantidade });
  if (!entrada.success) voltar('invalido');

  const token = await garantirTokenDoCarrinho();
  const resultado = await adicionarAoCarrinho(
    contexto,
    token,
    entrada.data.variacaoId,
    entrada.data.quantidade,
  );
  if (!resultado.ok) voltar(erroDoStatus(resultado.status));
  redirect('/carrinho');
}

/** Linha do carrinho: nova quantidade (1 a 20). */
export async function alterarNoCarrinhoAcao(formulario: FormData): Promise<void> {
  const variacaoId = variacaoIdSchema.safeParse(texto(formulario, 'variacao'));
  const entrada = alterarItemCarrinhoSchema.safeParse({
    quantidade: Number(texto(formulario, 'quantidade')),
  });
  if (!variacaoId.success || !entrada.success) redirect('/carrinho?erro=invalido');
  const contexto = await exigirLoja();
  if (!(await tokenDoCarrinho())) redirect('/carrinho');
  const token = await garantirTokenDoCarrinho();
  const resultado = await alterarNoCarrinho(
    contexto,
    token,
    variacaoId.data,
    entrada.data.quantidade,
  );
  redirect(resultado.ok ? '/carrinho' : `/carrinho?erro=${erroDoStatus(resultado.status)}`);
}

export async function removerDoCarrinhoAcao(formulario: FormData): Promise<void> {
  const variacaoId = variacaoIdSchema.safeParse(texto(formulario, 'variacao'));
  if (!variacaoId.success) redirect('/carrinho?erro=invalido');
  const contexto = await exigirLoja();
  if (!(await tokenDoCarrinho())) redirect('/carrinho');
  const token = await garantirTokenDoCarrinho();
  const resultado = await removerDoCarrinho(contexto, token, variacaoId.data);
  redirect(resultado.ok ? '/carrinho' : `/carrinho?erro=${erroDoStatus(resultado.status)}`);
}
