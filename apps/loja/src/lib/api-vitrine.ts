import {
  listaCategoriasVitrineRespostaSchema,
  listaProdutosVitrineRespostaSchema,
  lojaVitrineSchema,
  produtoVitrineRespostaSchema,
  subdominioDoHost,
  type CategoriaVitrine,
  type ListaProdutosVitrineResposta,
  type ListarProdutosVitrineConsulta,
  type LojaVitrine,
  type ProdutoVitrineResposta,
} from '@ecommerce/contratos';
import { unstable_cache } from 'next/cache';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { cabecalhosAssinados } from './assinatura';
import { configuracao } from './configuracao';
import { montarConsulta } from './consulta';

/*
 * Cliente da API para as rotas /vitrine (BFF, decisão 0005). Só roda no servidor da loja: a chave
 * da vitrine nunca vai para o navegador. Toda chamada é assinada com o Host da loja.
 */

/** Revalidação por tempo na 4a. A invalidação por evento chega na 4b. */
const SEGUNDOS_CACHE = 60;
const TEMPO_LIMITE_MS = 5_000;

/**
 * As leituras ficam em cache e são compartilhadas por todos os visitantes da loja. Por isso não
 * levam o IP de quem pediu (a API não limita leitura por IP). As escritas (carrinho, fatia 5)
 * levam o IP real do cliente.
 */
const IP_LEITURA_EM_CACHE = '0.0.0.0';

export class ErroVitrine extends Error {
  constructor(
    readonly status: number | null,
    mensagem: string,
    opcoes?: ErrorOptions,
  ) {
    super(mensagem, opcoes);
    this.name = 'ErroVitrine';
  }
}

/** GET assinado. 404 vira null (loja, produto ou categoria que não existe para o visitante). */
async function lerDaApi(host: string, caminhoComConsulta: string): Promise<unknown> {
  const { API_URL_INTERNA, CHAVE_VITRINE } = configuracao();
  const url = new URL(caminhoComConsulta, API_URL_INTERNA);
  // Assina o caminho como ele sai de fato (depois da normalização do URL).
  const caminho = `${url.pathname}${url.search}`;
  const cabecalhos = cabecalhosAssinados(CHAVE_VITRINE, {
    momento: String(Date.now()),
    metodo: 'GET',
    caminho,
    host,
    ip: IP_LEITURA_EM_CACHE,
  });

  let resposta: Response;
  try {
    resposta = await fetch(url, {
      method: 'GET',
      headers: { ...cabecalhos, accept: 'application/json' },
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
    });
  } catch (erro) {
    // A causa (rede, tempo esgotado) vai para o log do servidor; a página só mostra o erro genérico.
    throw new ErroVitrine(null, 'API da vitrine inacessível.', { cause: erro });
  }
  if (resposta.status === 404) return null;
  if (!resposta.ok) {
    throw new ErroVitrine(resposta.status, `API da vitrine respondeu ${resposta.status}.`);
  }
  return resposta.json();
}

/** Marca o 404 dentro da função em cache: erro lançado não é guardado. */
class NaoEncontrado extends Error {}

/**
 * Leitura com cache. A chave leva o Host e o caminho, nunca algo do visitante. As tags levam a
 * loja (`loja:{tenantId}`), para a invalidação da 4b. O 404 não é guardado: subdomínios
 * inventados não enchem o cache (a API tem o próprio cache negativo curto).
 */
async function lerEmCache(host: string, caminho: string, tags: string[]): Promise<unknown> {
  const ler = unstable_cache(
    async () => {
      const dados = await lerDaApi(host, caminho);
      if (dados === null) throw new NaoEncontrado();
      return dados;
    },
    ['vitrine-v1', host, caminho],
    { revalidate: SEGUNDOS_CACHE, tags },
  );
  try {
    return await ler();
  } catch (erro) {
    if (erro instanceof NaoEncontrado) return null;
    throw erro;
  }
}

export interface ContextoLoja {
  /** Host da requisição, já conferido contra DOMINIO_LOJAS. */
  host: string;
  loja: LojaVitrine;
}

/** Host da requisição, se for de uma loja (`<subdominio>.<DOMINIO_LOJAS>`); senão, null. */
async function hostDaLoja(): Promise<string | null> {
  const host = (await headers()).get('host');
  if (!host) return null;
  const subdominio = subdominioDoHost(host, configuracao().DOMINIO_LOJAS);
  return subdominio ? `${subdominio}.${configuracao().DOMINIO_LOJAS}` : null;
}

/**
 * Loja da requisição, uma vez por renderização. Host de fora do domínio das lojas nem chama a API.
 * Loja inexistente, pendente ou suspensa: null (a API não diz o motivo, e a loja também não).
 */
export const obterLoja = cache(async (): Promise<ContextoLoja | null> => {
  const host = await hostDaLoja();
  if (!host) return null;
  const dados = await lerEmCache(host, '/vitrine/loja', [`host:${host}`]);
  if (dados === null) return null;
  return { host, loja: lojaVitrineSchema.parse(dados) };
});

/** Loja da requisição ou a página 404. */
export async function exigirLoja(): Promise<ContextoLoja> {
  const contexto = await obterLoja();
  if (!contexto) notFound();
  return contexto;
}

function tagDaLoja({ loja }: ContextoLoja): string {
  return `loja:${loja.id}`;
}

export async function listarProdutos(
  contexto: ContextoLoja,
  consulta: Partial<ListarProdutosVitrineConsulta>,
): Promise<ListaProdutosVitrineResposta | null> {
  const caminho = `/vitrine/produtos${montarConsulta(consulta)}`;
  const dados = await lerEmCache(contexto.host, caminho, [tagDaLoja(contexto)]);
  return dados === null ? null : listaProdutosVitrineRespostaSchema.parse(dados);
}

export async function obterProduto(
  contexto: ContextoLoja,
  slug: string,
): Promise<ProdutoVitrineResposta | null> {
  const caminho = `/vitrine/produtos/${encodeURIComponent(slug)}`;
  const dados = await lerEmCache(contexto.host, caminho, [tagDaLoja(contexto)]);
  return dados === null ? null : produtoVitrineRespostaSchema.parse(dados);
}

export const listarCategorias = cache(
  async (contexto: ContextoLoja): Promise<CategoriaVitrine[]> => {
    const dados = await lerEmCache(contexto.host, '/vitrine/categorias', [tagDaLoja(contexto)]);
    return dados === null ? [] : listaCategoriasVitrineRespostaSchema.parse(dados).itens;
  },
);
