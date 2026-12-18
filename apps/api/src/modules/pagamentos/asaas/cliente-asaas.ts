import type { z } from 'zod';
import { ErroProvedorPagamento } from '../provedor-pagamento.js';

/** Registro mínimo de log: o Logger do Nest serve. */
export interface LogAsaas {
  warn(dados: Record<string, unknown>, mensagem: string): void;
}

export interface OpcoesClienteAsaas {
  /** URL base do ambiente da integração, terminada em /v3 (sem barra no fim). */
  urlBase: string;
  /** Chave de API do lojista. Só vai no cabeçalho `access_token`; nunca em log ou erro. */
  chaveApi: string;
  timeoutMs: number;
  /** Versão da aplicação, no User-Agent. */
  versao: string;
  log: LogAsaas;
  /** Para testes; padrão: o fetch global. */
  fetch?: typeof fetch;
}

type Metodo = 'GET' | 'POST' | 'PUT' | 'DELETE';

interface Requisicao {
  consulta?: Readonly<Record<string, string>>;
  corpo?: unknown;
  /** 404 devolve null em vez de erro (consulta de cobrança que o Asaas não conhece). */
  aceita404?: boolean;
}

/** Código de erro do Asaas que pode ir ao log (só identificador; nunca a descrição, que ecoa dados). */
const CODIGO_ASAAS = /^[a-z0-9_]{1,64}$/;

const erro = {
  credenciais: () =>
    new ErroProvedorPagamento('credenciais_invalidas', 'Chave de API recusada pelo Asaas.', false),
  limite: () =>
    new ErroProvedorPagamento('limite_provedor', 'Limite de requisições do Asaas atingido.', true),
  indisponivel: () =>
    new ErroProvedorPagamento('provedor_indisponivel', 'Asaas indisponível no momento.', true),
  recusada: () =>
    new ErroProvedorPagamento('requisicao_recusada', 'Requisição recusada pelo Asaas.', false),
  respostaInvalida: () =>
    new ErroProvedorPagamento('resposta_invalida', 'Resposta inesperada do Asaas.', true),
};

/**
 * Cliente HTTP do Asaas (etapa 5, fatia 3b; pendência B2 da decisão 0008). Cada chamada tem timeout
 * e a resposta é validada com Zod (só os campos usados). Todo erro vira ErroProvedorPagamento com
 * código normalizado, SEM `cause` e sem corpo, URL com consulta (que leva CPF) ou mensagem do Asaas.
 * O log leva só método, caminho sem consulta, status e o código de erro do Asaas.
 * Repetição e espera crescente ficam com a fila (BullMQ), nunca aqui.
 */
export class ClienteAsaas {
  private readonly fetch: typeof fetch;

  constructor(private readonly opcoes: OpcoesClienteAsaas) {
    this.fetch = opcoes.fetch ?? fetch;
  }

  get<T>(
    caminho: string,
    schema: z.ZodType<T>,
    requisicao?: Requisicao & { aceita404?: false },
  ): Promise<T>;
  get<T>(
    caminho: string,
    schema: z.ZodType<T>,
    requisicao: Requisicao & { aceita404: true },
  ): Promise<T | null>;
  get<T>(caminho: string, schema: z.ZodType<T>, requisicao: Requisicao = {}): Promise<T | null> {
    return this.requisitar('GET', caminho, schema, requisicao);
  }

  /** DELETE sem corpo; 404 devolve null (o recurso não existe nesta conta). */
  delete<T>(caminho: string, schema: z.ZodType<T>): Promise<T | null> {
    return this.requisitar('DELETE', caminho, schema, { aceita404: true });
  }

  post<T>(caminho: string, corpo: unknown, schema: z.ZodType<T>): Promise<T> {
    return this.enviar('POST', caminho, corpo, schema);
  }

  put<T>(caminho: string, corpo: unknown, schema: z.ZodType<T>): Promise<T> {
    return this.enviar('PUT', caminho, corpo, schema);
  }

  private async enviar<T>(
    metodo: 'POST' | 'PUT',
    caminho: string,
    corpo: unknown,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const resposta = await this.requisitar(metodo, caminho, schema, { corpo });
    if (resposta === null) throw erro.respostaInvalida();
    return resposta;
  }

  private async requisitar<T>(
    metodo: Metodo,
    caminho: string,
    schema: z.ZodType<T>,
    { consulta, corpo, aceita404 = false }: Requisicao,
  ): Promise<T | null> {
    const url = new URL(`${this.opcoes.urlBase.replace(/\/+$/, '')}${caminho}`);
    for (const [nome, valor] of Object.entries(consulta ?? {})) url.searchParams.set(nome, valor);
    const registro = { metodo, caminho: url.pathname };

    let resposta: Response;
    let texto: string | null;
    try {
      resposta = await this.fetch(url, {
        method: metodo,
        headers: {
          access_token: this.opcoes.chaveApi,
          'user-agent': `ecommerce-plataforma/${this.opcoes.versao}`,
          accept: 'application/json',
          ...(corpo === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(corpo === undefined ? {} : { body: JSON.stringify(corpo) }),
        signal: AbortSignal.timeout(this.opcoes.timeoutMs),
        redirect: 'error',
      });
      texto = await lerComTeto(resposta);
    } catch (falha) {
      // Timeout, rede ou redirecionamento. Nunca o erro original (pode trazer a URL com CPF).
      const motivo = falha instanceof Error && falha.name === 'TimeoutError' ? 'timeout' : 'rede';
      this.opcoes.log.warn({ ...registro, motivo }, 'chamada ao Asaas falhou');
      throw erro.indisponivel();
    }
    if (texto === null) {
      this.opcoes.log.warn(
        { ...registro, status: resposta.status },
        'resposta do Asaas grande demais',
      );
      throw erro.respostaInvalida();
    }

    if (resposta.status === 404 && aceita404) return null;
    if (!resposta.ok) {
      const codigo =
        resposta.status === 400 || resposta.status === 422 ? codigoDoAsaas(texto) : null;
      this.opcoes.log.warn(
        { ...registro, status: resposta.status, ...(codigo ? { codigo } : {}) },
        'chamada ao Asaas recusada',
      );
      if (resposta.status === 401 || resposta.status === 403) throw erro.credenciais();
      if (resposta.status === 429) throw erro.limite();
      if (resposta.status >= 500) throw erro.indisponivel();
      if (resposta.status >= 400) throw erro.recusada();
      throw erro.respostaInvalida();
    }

    let json: unknown;
    try {
      json = JSON.parse(texto);
    } catch {
      this.opcoes.log.warn(
        { ...registro, status: resposta.status },
        'resposta do Asaas não é JSON',
      );
      throw erro.respostaInvalida();
    }
    const lido = schema.safeParse(json);
    if (!lido.success) {
      // Só os caminhos dos campos, nunca os valores.
      const campos = lido.error.issues.slice(0, 5).map((p) => p.path.join('.'));
      this.opcoes.log.warn(
        { ...registro, status: resposta.status, campos },
        'resposta do Asaas fora do formato',
      );
      throw erro.respostaInvalida();
    }
    return lido.data;
  }
}

/** Maior corpo de resposta aceito do Asaas (as respostas usadas têm poucos KB). */
export const TETO_RESPOSTA_ASAAS = 256 * 1024;

/** Corpo como texto, ou null se passar do teto (lido em partes; o resto é descartado). */
async function lerComTeto(resposta: Response): Promise<string | null> {
  const declarado = Number(resposta.headers.get('content-length'));
  if (Number.isFinite(declarado) && declarado > TETO_RESPOSTA_ASAAS) {
    await resposta.body?.cancel();
    return null;
  }
  if (!resposta.body) return '';
  const partes: Uint8Array[] = [];
  let total = 0;
  for await (const parte of resposta.body as AsyncIterable<Uint8Array>) {
    total += parte.byteLength;
    if (total > TETO_RESPOSTA_ASAAS) {
      await resposta.body.cancel().catch(() => undefined);
      return null;
    }
    partes.push(parte);
  }
  return Buffer.concat(partes).toString('utf8');
}

/** Primeiro `errors[].code` do corpo de erro do Asaas, se for um identificador seguro. */
function codigoDoAsaas(texto: string): string | null {
  try {
    const corpo = JSON.parse(texto) as { errors?: { code?: unknown }[] };
    const codigo = Array.isArray(corpo?.errors) ? corpo.errors[0]?.code : undefined;
    return typeof codigo === 'string' && CODIGO_ASAAS.test(codigo) ? codigo : null;
  } catch {
    return null;
  }
}
