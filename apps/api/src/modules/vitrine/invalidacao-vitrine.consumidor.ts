import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import type { ConsumidorEvento } from '../../infra/eventos/consumidores.js';
import { REDIS } from '../../infra/redis/redis.module.js';
import { chaveRedisDaLoja } from '../../infra/redis/chaves.js';

/** Eventos que mudam o que a vitrine mostra. */
export const TIPOS_QUE_INVALIDAM_VITRINE = [
  'produto.criado',
  'produto.atualizado',
  'produto.arquivado',
  'estoque.alterado',
  'tema.publicado',
  'loja.contato_alterado',
] as const;

/**
 * Apaga o cache da vitrine da loja do evento (`tenant:<id>:vitrine`, decisão 0005): uma mudança de
 * produto mexe também nas listas, então a vitrine inteira da loja sai. Idempotente (DEL).
 * A loja vem do contexto do job, nunca dos dados do evento.
 *
 * Uma leitura que começou antes do COMMIT pode regravar um valor antigo depois do DEL: o TTL de
 * 60 s de cada campo limita esse atraso.
 */
@Injectable()
export class InvalidacaoVitrineConsumidor implements ConsumidorEvento {
  readonly nome = 'invalidacao-vitrine';
  readonly tipos: readonly string[] = TIPOS_QUE_INVALIDAM_VITRINE;

  constructor(
    private readonly contexto: ContextoRequisicao,
    @Inject(REDIS) private readonly redis: Pick<Redis, 'del'>,
  ) {}

  async tratar(): Promise<void> {
    await this.redis.del(chaveRedisDaLoja(this.contexto.tenantIdObrigatorio(), 'vitrine'));
  }
}
