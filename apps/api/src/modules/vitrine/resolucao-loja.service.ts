import { Inject, Injectable, Logger } from '@nestjs/common';
import { statusLojaSchema, type StatusLoja } from '@ecommerce/contratos';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { ResolvedorAcesso } from '../../infra/banco/resolvedor-acesso.service.js';
import { chaveRedisDaLoja, chaveRedisGlobal } from '../../infra/redis/chaves.js';
import { REDIS } from '../../infra/redis/redis.module.js';

/** Loja ativa: o cache dura pouco para uma suspensão valer rápido nas réplicas. */
const TTL_ATIVA_S = 300;
/**
 * Loja pendente ou suspensa, ou endereço sem loja: cache curto. Contra varredura, e para uma
 * leitura antiga gravada depois do invalidar() (corrida com a ativação) não segurar a loja fora
 * do ar por muito tempo.
 */
const TTL_CURTO_S = 30;
const AUSENTE = '-';

const cacheSchema = z.object({ t: z.uuid(), s: statusLojaSchema });

function lerJson(texto: string): unknown {
  try {
    return JSON.parse(texto);
  } catch {
    return null;
  }
}

export interface LojaResolvida {
  tenantId: string;
  status: StatusLoja;
}

/**
 * Subdomínio → loja (id e status), com cache no Redis em `host:sub:<subdominio>` (namespace global
 * da decisão 0005: só id e status, nada da loja). Redis fora do ar não derruba a vitrine: cai no
 * banco. Quem muda o status da loja chama invalidar() depois de gravar.
 */
@Injectable()
export class ResolucaoLojaService {
  private readonly logger = new Logger(ResolucaoLojaService.name);

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly resolvedor: ResolvedorAcesso,
  ) {}

  private chave(subdominio: string): string {
    return chaveRedisGlobal('host', 'sub', subdominio);
  }

  async porSubdominio(subdominio: string): Promise<LojaResolvida | null> {
    const chave = this.chave(subdominio);
    const emCache = await this.redis.get(chave).catch((erro: unknown) => {
      this.logger.warn({ erro: String(erro) }, 'cache de endereço indisponível');
      return null;
    });
    if (emCache === AUSENTE) return null;
    if (emCache) {
      const lido = cacheSchema.safeParse(lerJson(emCache));
      if (lido.success) return { tenantId: lido.data.t, status: lido.data.s };
    }

    const loja = await this.resolvedor.lojaPorSubdominio(subdominio);
    const valor = loja ? JSON.stringify({ t: loja.tenantId, s: loja.status }) : AUSENTE;
    await this.redis
      .set(chave, valor, 'EX', loja?.status === 'ativa' ? TTL_ATIVA_S : TTL_CURTO_S)
      .catch((erro: unknown) => {
        this.logger.warn({ erro: String(erro) }, 'cache de endereço indisponível');
      });
    return loja;
  }

  /**
   * Depois de mudar status ou subdomínio (já gravado no banco): a próxima requisição relê do
   * banco. Nunca lança: com o Redis fora do ar, o prazo do cache limita a defasagem, e a mudança
   * já confirmada no banco não vira erro para quem a fez.
   */
  async invalidar(subdominio: string, tenantId: string): Promise<void> {
    await this.apagarCache(subdominio, tenantId).catch((erro: unknown) => {
      this.logger.warn({ erro: String(erro) }, 'cache de endereço não invalidado');
    });
  }

  /**
   * O mesmo, mas lança se o Redis falhar: para o worker, que repete o evento. Apaga também o cache
   * da vitrine da loja, de onde a loja (BFF) serviria as páginas sem consultar a API;
   * `host:vitrine:<host>` só guarda o id e pode ficar.
   */
  async apagarCache(subdominio: string, tenantId: string): Promise<void> {
    await this.redis.del(this.chave(subdominio), chaveRedisDaLoja(tenantId, 'vitrine'));
  }
}
