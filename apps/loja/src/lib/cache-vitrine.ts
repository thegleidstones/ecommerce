import { createHash } from 'node:crypto';
import { Redis } from 'ioredis';
import { configuracao } from './configuracao';
import { registrar } from './log';

/*
 * Cache das leituras da vitrine no Redis, compartilhado pelas réplicas da loja (decisão 0005).
 * O cache fica nos dados, nunca no HTML (que leva o nonce da CSP).
 *
 * - `host:vitrine:<host>` → id da loja (namespace global "host": só o id, nada da loja).
 * - `tenant:<id>:vitrine` → hash com uma entrada por Host e caminho da API (campo = SHA-256 dos dois),
 *   cada campo com TTL próprio (HEXPIRE). Invalidar a vitrine de uma loja é apagar uma chave só
 *   (4b: consumidor do outbox).
 *
 * Redis fora do ar nunca derruba a vitrine: a leitura cai direto na API.
 */

/** Revalidação por tempo na 4a. A invalidação por evento chega na 4b. */
export const SEGUNDOS_CACHE = 60;
/** Teto da chave inteira: um hash esquecido some mesmo que um campo fique sem TTL. */
const SEGUNDOS_HASH = 3_600;
/** Resposta maior que isso não vai para o cache (protege a memória do Redis). */
const BYTES_MAXIMOS = 512 * 1024;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

export function chaveHost(host: string): string {
  if (!HOST.test(host)) throw new Error('Host inválido para a chave de cache.');
  return `host:vitrine:${host}`;
}

export function chaveVitrineDaLoja(tenantId: string): string {
  if (!UUID.test(tenantId)) throw new Error('Chave de Redis sem loja válida.');
  return `tenant:${tenantId.toLowerCase()}:vitrine`;
}

/**
 * Campo do hash: Host e caminho, em hash (a consulta vem da URL do visitante; tamanho fixo). O Host
 * entra porque o id da loja pode vir do índice (até 60 s) e o dado vem da API resolvido pelo Host:
 * se o endereço passar para outra loja nessa janela, o dado gravado na chave antiga só é lido de
 * volta por esse mesmo Host, nunca pelos outros endereços da loja antiga.
 */
export function campoDoCaminho(host: string, caminho: string): string {
  return createHash('sha256').update(`${host}\n${caminho}`).digest('hex');
}

/** Só o necessário do ioredis, para os testes trocarem o cliente. */
export type ClienteRedis = Pick<Redis, 'get' | 'hget' | 'hdel' | 'multi' | 'status'>;

export class CacheVitrine {
  constructor(private readonly redis: ClienteRedis | null) {}

  get ligado(): boolean {
    return this.redis !== null;
  }

  /**
   * Cliente pronto para comandos. Conectando (logo depois de subir) ou reconectando conta como
   * ausência de cache, sem aviso: o erro de conexão já é registrado pelo ouvinte de 'error'.
   */
  private pronto(): ClienteRedis | null {
    return this.redis?.status === 'ready' ? this.redis : null;
  }

  /** Id da loja do Host, se estiver em cache. */
  async lojaDoHost(host: string): Promise<string | null> {
    const redis = this.pronto();
    if (!redis) return null;
    try {
      const id = await redis.get(chaveHost(host));
      return id && UUID.test(id) ? id : null;
    } catch (erro) {
      return falha('ler endereço', erro, null);
    }
  }

  /** Dados em cache da loja para Host e caminho, ou undefined (ausente, ilegível ou Redis fora). */
  async ler(tenantId: string, host: string, caminho: string): Promise<unknown> {
    const redis = this.pronto();
    if (!redis) return undefined;
    try {
      const texto = await redis.hget(chaveVitrineDaLoja(tenantId), campoDoCaminho(host, caminho));
      return texto === null ? undefined : JSON.parse(texto);
    } catch (erro) {
      return falha('ler', erro, undefined);
    }
  }

  /**
   * Grava a resposta da API. `indice` também grava o endereço → loja (só na leitura da loja, cujo
   * id vem da própria resposta).
   */
  async gravar(
    tenantId: string,
    host: string,
    caminho: string,
    dados: unknown,
    opcoes: { indice?: boolean } = {},
  ): Promise<void> {
    const redis = this.pronto();
    if (!redis) return;
    try {
      const texto = JSON.stringify(dados);
      if (Buffer.byteLength(texto) > BYTES_MAXIMOS) return;
      const chave = chaveVitrineDaLoja(tenantId);
      const campo = campoDoCaminho(host, caminho);
      const transacao = redis
        .multi()
        .hset(chave, campo, texto)
        .hexpire(chave, SEGUNDOS_CACHE, 'FIELDS', 1, campo)
        .expire(chave, SEGUNDOS_HASH);
      if (opcoes.indice)
        transacao.set(chaveHost(host), tenantId.toLowerCase(), 'EX', SEGUNDOS_CACHE);
      // O ioredis não lança erro por comando dentro do MULTI: devolve [erro, resultado] de cada um.
      const resultados = await transacao.exec();
      const erroComando = resultados?.find(([erro]) => erro !== null)?.[0];
      if (resultados === null || erroComando) {
        // Sem o TTL do campo (ex.: Redis anterior ao 7.4, sem HEXPIRE), o dado não pode ficar.
        await redis.hdel(chave, campo).catch(() => undefined);
        falha('gravar', erroComando ?? new Error('transação descartada'), undefined);
      }
    } catch (erro) {
      falha('gravar', erro, undefined);
    }
  }
}

let ultimoAviso = 0;

/** Registra a falha (no máximo uma vez a cada 10 s, sem detalhes da conexão) e segue sem cache. */
function falha<T>(operacao: string, erro: unknown, valor: T): T {
  const agora = Date.now();
  if (agora - ultimoAviso > 10_000) {
    ultimoAviso = agora;
    registrar('warn', 'cache da vitrine indisponível', {
      operacao,
      erro: erro instanceof Error ? erro.name : 'desconhecido',
    });
  }
  return valor;
}

let cliente: Redis | null | undefined;

/** Cliente único do processo. Sem REDIS_URL (só em dev), a vitrine lê direto da API. */
export function clienteRedis(): Redis | null {
  if (cliente === undefined) {
    const url = configuracao().REDIS_URL;
    cliente = url
      ? new Redis(url, {
          // Falha rápido em vez de enfileirar: a leitura cai na API.
          enableOfflineQueue: false,
          maxRetriesPerRequest: 1,
          commandTimeout: 500,
          connectTimeout: 2_000,
          connectionName: 'loja',
        })
      : null;
    // Sem o ouvinte, um erro de conexão derrubaria o processo. O aviso é limitado em falha().
    cliente?.on('error', (erro: unknown) => falha('conectar', erro, undefined));
  }
  return cliente;
}

let instancia: CacheVitrine | undefined;

export function cacheVitrine(): CacheVitrine {
  instancia ??= new CacheVitrine(clienteRedis());
  return instancia;
}
