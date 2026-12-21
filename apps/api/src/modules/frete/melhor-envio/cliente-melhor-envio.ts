import { z } from 'zod';
import { lerComTeto } from '../../../infra/http/ler-com-teto.js';
import { ErroProvedorFrete } from '../provedor-frete.js';

/** Registro mínimo de log: o Logger do Nest serve. */
export interface LogMelhorEnvio {
  warn(dados: Record<string, unknown>, mensagem: string): void;
}

/** Aplicativo da plataforma no Melhor Envio (um por ambiente). */
export interface AplicativoMelhorEnvio {
  clientId: string;
  /** Só vai no corpo de /oauth/token; nunca em log ou erro. */
  clientSecret: string;
  /** URL de retorno, idêntica à cadastrada no aplicativo. */
  redirectUri: string;
}

export interface OpcoesClienteMelhorEnvio {
  /** URL base do ambiente, sem barra no fim. */
  urlBase: string;
  /** E-mail de contato da plataforma: obrigatório no User-Agent. */
  contato: string;
  versao: string;
  timeoutMs: number;
  log: LogMelhorEnvio;
  /** Para testes; padrão: o fetch global. */
  fetch?: typeof fetch;
}

/** Token que cabe num cabeçalho HTTP (ASCII visível, sem espaço). */
const tokenSchema = z.string().regex(/^[\x21-\x7e]{1,8192}$/);

/** Credenciais guardadas (cifradas) da loja. */
export const credenciaisMelhorEnvioSchema = z.object({
  accessToken: tokenSchema,
  refreshToken: tokenSchema,
});
export type CredenciaisMelhorEnvio = z.infer<typeof credenciaisMelhorEnvioSchema>;

export interface TokensMelhorEnvio {
  credenciais: CredenciaisMelhorEnvio;
  expiraEm: Date;
}

const respostaTokenSchema = z.object({
  access_token: tokenSchema,
  refresh_token: tokenSchema,
  /** Segundos (30 dias, na documentação). */
  expires_in: z
    .int()
    .min(1)
    .max(366 * 24 * 3600),
});

/**
 * Tempo da renovação, que roda no worker sem ninguém esperando: desistir cedo perderia o refresh
 * token novo, com o anterior já gasto. Bem abaixo da trava da renovação (60 s).
 */
export const TIMEOUT_RENOVACAO_MS = 20_000;

/** Maior corpo de resposta aceito (uma cotação tem dezenas de KB). */
export const TETO_RESPOSTA_MELHOR_ENVIO = 256 * 1024;

/** Nome da plataforma no User-Agent e no campo `platform` das etiquetas. */
export const AGENTE = 'ecommerce-plataforma';

/** Código de erro que pode ir ao log (só identificador; nunca a descrição). */
const CODIGO = /^[a-z0-9_]{1,64}$/;

const erro = {
  credenciais: () =>
    new ErroProvedorFrete('credenciais_invalidas', 'Acesso recusado pelo Melhor Envio.', false),
  limite: () => new ErroProvedorFrete('limite_provedor', 'Limite do Melhor Envio atingido.', true),
  indisponivel: () =>
    new ErroProvedorFrete('provedor_indisponivel', 'Melhor Envio indisponível no momento.', true),
  recusada: () =>
    new ErroProvedorFrete('requisicao_recusada', 'Requisição recusada pelo Melhor Envio.', false),
  respostaInvalida: () =>
    new ErroProvedorFrete('resposta_invalida', 'Resposta inesperada do Melhor Envio.', true),
  /** O código ou o refresh token não vale mais: só o lojista resolve, autorizando de novo. */
  autorizacao: () =>
    new ErroProvedorFrete('reautorizar', 'Autorização recusada pelo Melhor Envio.', false),
  /** Problema da plataforma (client_id, secret ou pedido), nunca da loja. */
  aplicativo: () =>
    new ErroProvedorFrete('aplicativo_recusado', 'Melhor Envio recusou o aplicativo.', true),
};

/**
 * Cliente HTTP do Melhor Envio (etapa 5, fatia 8a; docs/integracoes/melhor-envio.md). Cada chamada
 * tem timeout e teto do corpo, e a resposta é validada com Zod. Todo erro vira ErroProvedorFrete com
 * código normalizado, SEM `cause` e sem corpo nem mensagem do provedor. O log leva só o caminho, o
 * status e o código de erro. Repetição fica com a fila, nunca aqui.
 */
export class ClienteMelhorEnvio {
  private readonly fetch: typeof fetch;

  constructor(private readonly opcoes: OpcoesClienteMelhorEnvio) {
    this.fetch = opcoes.fetch ?? fetch;
  }

  /** Origem (esquema, host e porta) do ambiente: a URL de impressão tem de ser dela. */
  get origem(): string {
    return new URL(this.opcoes.urlBase).origin;
  }

  /**
   * POST numa rota da API, com o token da loja. `recusa` traduz um 4xx (fora 401, 403 e 429) num
   * erro próprio da rota (ex.: saldo insuficiente); null cai no `requisicao_recusada`. Ela recebe o
   * corpo do provedor só para decidir: nada dele vai para o erro ou o log.
   */
  async post<T>(
    accessToken: string,
    caminho: string,
    corpo: unknown,
    schema: z.ZodType<T>,
    recusa?: (status: number, texto: string) => ErroProvedorFrete | null,
  ): Promise<T> {
    const resposta = await this.enviar('POST', caminho, corpo, {
      authorization: `Bearer ${accessToken}`,
    });
    return this.daLoja(caminho, resposta, schema, recusa);
  }

  /** GET numa rota da API, com o token da loja. */
  async get<T>(accessToken: string, caminho: string, schema: z.ZodType<T>): Promise<T> {
    const resposta = await this.enviar('GET', caminho, undefined, {
      authorization: `Bearer ${accessToken}`,
    });
    return this.daLoja(caminho, resposta, schema);
  }

  private daLoja<T>(
    caminho: string,
    { status, texto }: { status: number; texto: string },
    schema: z.ZodType<T>,
    recusa?: (status: number, texto: string) => ErroProvedorFrete | null,
  ): T {
    if (status < 200 || status >= 300) {
      this.recusa(caminho, status, null);
      if (status === 401 || status === 403) throw erro.credenciais();
      if (status >= 400 && status < 500 && status !== 429) {
        throw recusa?.(status, texto) ?? erro.recusada();
      }
      throw this.erroTransitorio(status);
    }
    return this.ler(caminho, texto, schema);
  }

  /** Troca o código da autorização pelos tokens da loja. */
  trocarCodigo(aplicativo: AplicativoMelhorEnvio, code: string): Promise<TokensMelhorEnvio> {
    return this.pedirToken(aplicativo, { grant_type: 'authorization_code', code });
  }

  /** Renova os tokens (o refresh token da resposta substitui o anterior). */
  renovarTokens(
    aplicativo: AplicativoMelhorEnvio,
    refreshToken: string,
  ): Promise<TokensMelhorEnvio> {
    return this.pedirToken(
      aplicativo,
      { grant_type: 'refresh_token', refresh_token: refreshToken },
      TIMEOUT_RENOVACAO_MS,
    );
  }

  private async pedirToken(
    aplicativo: AplicativoMelhorEnvio,
    concessao: Record<string, string>,
    timeoutMs?: number,
  ): Promise<TokensMelhorEnvio> {
    const caminho = '/oauth/token';
    // Antes da chamada: o vencimento nunca fica depois do real.
    const agora = Date.now();
    const { status, texto } = await this.enviar(
      'POST',
      caminho,
      {
        ...concessao,
        client_id: Number(aplicativo.clientId),
        client_secret: aplicativo.clientSecret,
        redirect_uri: aplicativo.redirectUri,
      },
      {},
      timeoutMs,
    );
    if (status < 200 || status >= 300) {
      const codigo = codigoDoErro(texto);
      this.recusa(caminho, status, codigo);
      if (status < 400 || status === 429 || status >= 500) throw this.erroTransitorio(status);
      // Só o que diz com clareza que o código ou o token não vale. O 400 `invalid_request` também é
      // campo faltando: na dúvida, problema da plataforma, sem culpar a loja.
      const daLoja = codigo === 'invalid_grant' || (codigo === 'invalid_request' && status === 401);
      throw daLoja ? erro.autorizacao() : erro.aplicativo();
    }
    const lido = this.ler(caminho, texto, respostaTokenSchema);
    return {
      credenciais: { accessToken: lido.access_token, refreshToken: lido.refresh_token },
      expiraEm: new Date(agora + lido.expires_in * 1000),
    };
  }

  private async enviar(
    metodo: 'GET' | 'POST',
    caminho: string,
    corpo: unknown,
    cabecalhos: Record<string, string> = {},
    timeoutMs = this.opcoes.timeoutMs,
  ): Promise<{ status: number; texto: string }> {
    let status: number;
    let texto: string | null;
    try {
      const resposta = await this.fetch(`${this.opcoes.urlBase}${caminho}`, {
        method: metodo,
        headers: {
          ...cabecalhos,
          accept: 'application/json',
          ...(metodo === 'POST' ? { 'content-type': 'application/json' } : {}),
          'user-agent': `${AGENTE}/${this.opcoes.versao} (${this.opcoes.contato})`,
        },
        ...(metodo === 'POST' ? { body: JSON.stringify(corpo) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      });
      status = resposta.status;
      texto = await lerComTeto(resposta, TETO_RESPOSTA_MELHOR_ENVIO);
    } catch (falha) {
      // Timeout, rede ou redirecionamento. Nunca o erro original.
      const motivo = falha instanceof Error && falha.name === 'TimeoutError' ? 'timeout' : 'rede';
      this.opcoes.log.warn({ caminho, motivo }, 'chamada ao Melhor Envio falhou');
      throw erro.indisponivel();
    }
    if (texto === null) {
      this.opcoes.log.warn({ caminho, status }, 'resposta do Melhor Envio grande demais');
      throw erro.respostaInvalida();
    }
    return { status, texto };
  }

  private recusa(caminho: string, status: number, codigo: string | null): void {
    this.opcoes.log.warn(
      { caminho, status, ...(codigo ? { codigo } : {}) },
      'chamada ao Melhor Envio recusada',
    );
  }

  private erroTransitorio(status: number): ErroProvedorFrete {
    if (status === 429) return erro.limite();
    return status >= 500 ? erro.indisponivel() : erro.respostaInvalida();
  }

  private ler<T>(caminho: string, texto: string, schema: z.ZodType<T>): T {
    let json: unknown;
    try {
      json = JSON.parse(texto);
    } catch {
      this.opcoes.log.warn({ caminho }, 'resposta do Melhor Envio não é JSON');
      throw erro.respostaInvalida();
    }
    const lido = schema.safeParse(json);
    if (!lido.success) {
      // Só os caminhos dos campos, nunca os valores.
      const campos = lido.error.issues.slice(0, 5).map((p) => p.path.join('.'));
      this.opcoes.log.warn({ caminho, campos }, 'resposta do Melhor Envio fora do formato');
      throw erro.respostaInvalida();
    }
    return lido.data;
  }
}

/** Campo `error` do corpo de erro do OAuth, se for um identificador seguro. */
function codigoDoErro(texto: string): string | null {
  try {
    const codigo = (JSON.parse(texto) as { error?: unknown } | null)?.error;
    return typeof codigo === 'string' && CODIGO.test(codigo) ? codigo : null;
  } catch {
    return null;
  }
}
