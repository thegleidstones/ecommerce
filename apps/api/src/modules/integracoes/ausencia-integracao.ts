import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { chaveRedisDaLoja } from '../../infra/redis/chaves.js';
import { REDIS } from '../../infra/redis/redis.module.js';

/** Validade da marca: curta, porque só poupa o banco de webhooks para lojas sem a integração. */
export const VALIDADE_AUSENCIA_SEGUNDOS = 5 * 60;

/**
 * Cache negativo de "loja sem integração com o provedor" (etapa 5, fatia 3c; B1 da decisão 0008).
 * O webhook de uma loja sem a integração (ou inexistente) marca a ausência, e os seguintes
 * respondem 404 sem consultar o banco. Conectar a integração e um teste de conexão `ok` apagam a
 * marca (o teste cobre o webhook que leu o banco antes do commit da conexão e marcou depois).
 */
@Injectable()
export class AusenciaIntegracao {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async marcada(tenantId: string, provedor: string): Promise<boolean> {
    return (await this.redis.exists(this.chave(tenantId, provedor))) === 1;
  }

  async marcar(tenantId: string, provedor: string): Promise<void> {
    await this.redis.set(this.chave(tenantId, provedor), '1', 'EX', VALIDADE_AUSENCIA_SEGUNDOS);
  }

  async limpar(tenantId: string, provedor: string): Promise<void> {
    await this.redis.del(this.chave(tenantId, provedor));
  }

  private chave(tenantId: string, provedor: string): string {
    return chaveRedisDaLoja(tenantId, 'integracao-ausente', provedor);
  }
}
