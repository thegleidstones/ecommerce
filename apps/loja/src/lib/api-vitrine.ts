import 'server-only';
import {
  CARRINHO_VAZIO,
  carrinhoVitrineSchema,
  cotacaoFreteRespostaSchema,
  pagamentoVitrineRespostaSchema,
  pedidoRespostaSchema,
  type CheckoutEntrada,
  type CotacaoFreteResposta,
  type PagamentoVitrineResposta,
  type PedidoResposta,
  listaCategoriasVitrineRespostaSchema,
  listaProdutosVitrineRespostaSchema,
  lojaVitrineSchema,
  produtoVitrineRespostaSchema,
  type CarrinhoVitrine,
  type CategoriaVitrine,
  type ListaProdutosVitrineResposta,
  type ListarProdutosVitrineConsulta,
  type LojaVitrine,
  type ProdutoVitrineResposta,
} from '@ecommerce/contratos';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { cabecalhosAssinados, resumoCorpo } from './assinatura';
import { cacheVitrine } from './cache-vitrine';
import { configuracao } from './configuracao';
import { montarConsulta } from './consulta';
import { hostDaRequisicao } from './host';
import { ipDoCliente } from './ip-cliente';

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
    corpo: resumoCorpo(undefined),
    carrinho: '',
    idempotencia: '',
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

async function hostDaLoja(): Promise<string | null> {
  const cabecalhos = await headers();
  return hostDaRequisicao(
    cabecalhos.get('host'),
    cabecalhos.get('x-forwarded-host'),
    configuracao().DOMINIO_LOJAS,
  );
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

/**
 * Formas de pagamento que a loja aceita agora (etapa 5, fatia 4b) e o desafio anti-robô que o
 * checkout exige (fatia 7; null: nenhum). Direto da API, nunca em cache:
 * o checkout reflete na hora o que o dono mudou no painel. Lista vazia sem integração ativa.
 * Vai assinada com o IP genérico de `lerDaApi` (`IP_LEITURA_EM_CACHE`): a API não limita esta
 * leitura por IP. Se um dia limitar, passar a usar o IP real do cliente (`chamarComprador`).
 */
export async function lerPagamento(contexto: ContextoLoja): Promise<PagamentoVitrineResposta> {
  const dados = await lerDaApi(contexto.host, '/vitrine/pagamento');
  return pagamentoVitrineRespostaSchema.parse(dados ?? { metodos: [] });
}

export const listarCategorias = cache(
  async (contexto: ContextoLoja): Promise<CategoriaVitrine[]> => {
    const dados = await lerEmCache(contexto, '/vitrine/categorias');
    return dados === null ? [] : listaCategoriasVitrineRespostaSchema.parse(dados).itens;
  },
);

/** Resposta do carrinho: o carrinho atualizado ou o status do erro (400, 404, 409, 429). */
export type ResultadoCarrinho =
  { ok: true; carrinho: CarrinhoVitrine } | { ok: false; status: number };

/** Resposta crua de uma chamada do comprador: o status e o corpo (JSON ou null). */
export interface RespostaComprador {
  status: number;
  corpo: unknown;
}

/**
 * Chamada do comprador (carrinho, frete, checkout, pedido), nunca em cache: leva o IP real do
 * cliente (limites por IP), o token do carrinho, o corpo exato e, no checkout, a Idempotency-Key,
 * tudo na assinatura. Só a falha de rede vira exceção; o status fica para quem chamou.
 */
async function chamarComprador(
  contexto: ContextoLoja,
  metodo: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  caminho: string,
  token: string | null,
  dados?: unknown,
  idempotencia?: string,
): Promise<RespostaComprador> {
  const { API_URL_INTERNA, CHAVE_VITRINE, SALTOS_PROXY } = configuracao();
  const url = new URL(caminho, API_URL_INTERNA);
  const corpo = dados === undefined ? undefined : JSON.stringify(dados);
  const ip = ipDoCliente((await headers()).get('x-forwarded-for'), SALTOS_PROXY);
  const cabecalhos = cabecalhosAssinados(CHAVE_VITRINE, {
    momento: String(Date.now()),
    metodo,
    caminho: `${url.pathname}${url.search}`,
    host: contexto.host,
    ip,
    corpo: resumoCorpo(corpo),
    carrinho: token ?? '',
    idempotencia: idempotencia ?? '',
  });

  let resposta: Response;
  try {
    resposta = await fetch(url, {
      method: metodo,
      headers: {
        ...cabecalhos,
        accept: 'application/json',
        ...(corpo === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(corpo === undefined ? {} : { body: corpo }),
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
    });
  } catch (erro) {
    throw new ErroVitrine(null, 'API da vitrine inacessível.', { cause: erro });
  }
  const tipo = resposta.headers.get('content-type') ?? '';
  const json: unknown = tipo.includes('application/json')
    ? await resposta.json().catch(() => null)
    : null;
  return { status: resposta.status, corpo: json };
}

/** Erros esperados de quem compra (item esgotado, removido, limite): a página mostra o aviso. */
const STATUS_ESPERADOS_CARRINHO = [400, 404, 409, 429];

async function chamarCarrinho(
  contexto: ContextoLoja,
  metodo: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  caminho: string,
  token: string | null,
  dados?: unknown,
): Promise<ResultadoCarrinho> {
  const { status, corpo } = await chamarComprador(contexto, metodo, caminho, token, dados);
  if (status >= 200 && status < 300) {
    return { ok: true, carrinho: carrinhoVitrineSchema.parse(corpo) };
  }
  if (STATUS_ESPERADOS_CARRINHO.includes(status)) return { ok: false, status };
  throw new ErroVitrine(status, `API da vitrine respondeu ${status}.`);
}

export async function lerCarrinho(
  contexto: ContextoLoja,
  token: string | null,
): Promise<CarrinhoVitrine> {
  if (!token) return CARRINHO_VAZIO;
  const resultado = await chamarCarrinho(contexto, 'GET', '/vitrine/carrinho', token);
  if (!resultado.ok) throw new ErroVitrine(resultado.status, 'Carrinho indisponível.');
  return resultado.carrinho;
}

export function adicionarAoCarrinho(
  contexto: ContextoLoja,
  token: string,
  variacaoId: string,
  quantidade: number,
): Promise<ResultadoCarrinho> {
  return chamarCarrinho(contexto, 'POST', '/vitrine/carrinho/itens', token, {
    variacaoId,
    quantidade,
  });
}

export function alterarNoCarrinho(
  contexto: ContextoLoja,
  token: string,
  variacaoId: string,
  quantidade: number,
): Promise<ResultadoCarrinho> {
  return chamarCarrinho(
    contexto,
    'PATCH',
    `/vitrine/carrinho/itens/${encodeURIComponent(variacaoId)}`,
    token,
    { quantidade },
  );
}

export function removerDoCarrinho(
  contexto: ContextoLoja,
  token: string,
  variacaoId: string,
): Promise<ResultadoCarrinho> {
  return chamarCarrinho(
    contexto,
    'DELETE',
    `/vitrine/carrinho/itens/${encodeURIComponent(variacaoId)}`,
    token,
  );
}

/**
 * Cotação do frete do carrinho para um CEP (8 dígitos). null: carrinho vazio, limite, recusa ou
 * provedor fora do ar sem contingência (503). Lista vazia: nenhuma transportadora atende o CEP.
 */
export async function cotarFrete(
  contexto: ContextoLoja,
  token: string,
  cep: string,
): Promise<CotacaoFreteResposta | null> {
  const { status, corpo } = await chamarComprador(
    contexto,
    'POST',
    '/vitrine/frete/cotacao',
    token,
    { cep },
  );
  if (status === 200) return cotacaoFreteRespostaSchema.parse(corpo);
  if (STATUS_ESPERADOS_CARRINHO.includes(status) || status === 503) return null;
  throw new ErroVitrine(status, `API da vitrine respondeu ${status}.`);
}

/**
 * POST /vitrine/checkout com a Idempotency-Key assinada. Devolve a resposta crua: quem chama a
 * interpreta (`interpretarCheckout`). Falha de rede vira ErroVitrine (repetir com a mesma chave é
 * seguro).
 */
export function finalizarCompra(
  contexto: ContextoLoja,
  token: string,
  chaveIdempotencia: string,
  entrada: CheckoutEntrada,
): Promise<RespostaComprador> {
  return chamarComprador(contexto, 'POST', '/vitrine/checkout', token, entrada, chaveIdempotencia);
}

/** Resultado do botão de teste: aceito, fora das condições (409) ou qualquer outra falha. */
export type ResultadoSimulacao = 'ok' | 'nao_simulavel' | 'erro';

/**
 * POST /vitrine/pedidos/:id/simular-pagamento (fatia 4b; só com o provedor falso). A API responde
 * 202 sem esperar a confirmação: o pago aparece no refresh da página.
 */
export async function simularPagamento(
  contexto: ContextoLoja,
  token: string,
  pedidoId: string,
): Promise<ResultadoSimulacao> {
  let status: number;
  try {
    ({ status } = await chamarComprador(
      contexto,
      'POST',
      `/vitrine/pedidos/${encodeURIComponent(pedidoId)}/simular-pagamento`,
      token,
    ));
  } catch {
    return 'erro';
  }
  if (status === 202) return 'ok';
  if (status === 409) return 'nao_simulavel';
  return 'erro';
}

/** Pedido do comprador, lido com o token do carrinho que o criou. 404: null. */
export async function lerPedido(
  contexto: ContextoLoja,
  token: string,
  pedidoId: string,
): Promise<PedidoResposta | null> {
  const { status, corpo } = await chamarComprador(
    contexto,
    'GET',
    `/vitrine/pedidos/${encodeURIComponent(pedidoId)}`,
    token,
  );
  if (status === 200) return pedidoRespostaSchema.parse(corpo);
  if (status === 404 || status === 400) return null;
  throw new ErroVitrine(status, `API da vitrine respondeu ${status}.`);
}
