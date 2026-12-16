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
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { cabecalhosAssinados } from './assinatura';
import { cacheVitrine } from './cache-vitrine';
import { configuracao } from './configuracao';
import { montarConsulta } from './consulta';

/*
 * Cliente da API para as rotas /vitrine (BFF, decisão 0005). Só roda no servidor da loja: a chave
 * da vitrine nunca vai para o navegador. Toda chamada é assinada com o Host da loja.
 */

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

/** Leituras iguais ao mesmo tempo (mesmo Host e caminho) fazem uma chamada só à API. */
const emAndamento = new Map<string, Promise<unknown>>();

function unico<T>(chave: string, ler: () => Promise<T>): Promise<T> {
  const atual = emAndamento.get(chave);
  if (atual) return atual as Promise<T>;
  const promessa = ler().finally(() => emAndamento.delete(chave));
  emAndamento.set(chave, promessa);
  return promessa;
}

/**
 * Leitura do catálogo com cache no Redis (`tenant:{id}:vitrine`, src/lib/cache-vitrine.ts). A
 * chave leva a loja e o caminho, nunca algo do visitante. O 404 não é guardado: caminhos
 * inventados não enchem o cache.
 */
async function lerEmCache(contexto: ContextoLoja, caminho: string): Promise<unknown> {
  const cacheLoja = cacheVitrine();
  const emCache = await cacheLoja.ler(contexto.loja.id, contexto.host, caminho);
  if (emCache !== undefined) return emCache;
  return unico(`${contexto.host}|${caminho}`, async () => {
    const dados = await lerDaApi(contexto.host, caminho);
    if (dados !== null) await cacheLoja.gravar(contexto.loja.id, contexto.host, caminho, dados);
    return dados;
  });
}

const CAMINHO_LOJA = '/vitrine/loja';

/**
 * Dados da loja do Host: índice `host:vitrine:<host>` → id, depois o hash da loja. Um valor em
 * cache que não confere com o Host (outro subdomínio, outro id ou formato inválido) é ignorado.
 */
async function lerLoja(host: string): Promise<LojaVitrine | null> {
  const cacheLoja = cacheVitrine();
  const subdominio = host.slice(0, host.indexOf('.'));
  const id = await cacheLoja.lojaDoHost(host);
  if (id) {
    const lido = lojaVitrineSchema.safeParse(await cacheLoja.ler(id, host, CAMINHO_LOJA));
    if (lido.success && lido.data.id === id && lido.data.subdominio === subdominio) {
      return lido.data;
    }
  }
  return unico(`${host}|${CAMINHO_LOJA}`, async () => {
    const resposta = await lerDaApi(host, CAMINHO_LOJA);
    if (resposta === null) return null;
    const loja = lojaVitrineSchema.parse(resposta);
    await cacheLoja.gravar(loja.id, host, CAMINHO_LOJA, resposta, { indice: true });
    return loja;
  });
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
  const loja = await lerLoja(host);
  return loja ? { host, loja } : null;
});

/** Loja da requisição ou a página 404. */
export async function exigirLoja(): Promise<ContextoLoja> {
  const contexto = await obterLoja();
  if (!contexto) notFound();
  return contexto;
}

export async function listarProdutos(
  contexto: ContextoLoja,
  consulta: Partial<ListarProdutosVitrineConsulta>,
): Promise<ListaProdutosVitrineResposta | null> {
  const caminho = `/vitrine/produtos${montarConsulta(consulta)}`;
  const dados = await lerEmCache(contexto, caminho);
  return dados === null ? null : listaProdutosVitrineRespostaSchema.parse(dados);
}

export async function obterProduto(
  contexto: ContextoLoja,
  slug: string,
): Promise<ProdutoVitrineResposta | null> {
  const caminho = `/vitrine/produtos/${encodeURIComponent(slug)}`;
  const dados = await lerEmCache(contexto, caminho);
  return dados === null ? null : produtoVitrineRespostaSchema.parse(dados);
}

export const listarCategorias = cache(
  async (contexto: ContextoLoja): Promise<CategoriaVitrine[]> => {
    const dados = await lerEmCache(contexto, '/vitrine/categorias');
    return dados === null ? [] : listaCategoriasVitrineRespostaSchema.parse(dados).itens;
  },
);
