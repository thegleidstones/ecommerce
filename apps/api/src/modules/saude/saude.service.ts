import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type {
  EstadoDependencia,
  SaudeProntoResposta,
  SaudeVivoResposta,
  Servico,
} from '@ecommerce/contratos';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { POOL_PG } from '../../infra/banco/pool-app.js';
import { POOL_PLATAFORMA } from '../../infra/banco/pool-plataforma.js';
import { POOL_SISTEMA } from '../../infra/banco/pool-sistema.js';
import { REDIS } from '../../infra/redis/redis.module.js';
import { EstadoProcesso } from './estado-processo.service.js';

export const SERVICO = Symbol('SERVICO');
export const TEMPO_LIMITE_VERIFICACAO_MS = 2_000;

/** Só o que a verificação usa de cada cliente (facilita os testes). */
export interface ConsultaBanco {
  query(sql: string): Promise<unknown>;
}
export interface PingRedis {
  ping(): Promise<unknown>;
}

@Injectable()
export class SaudeService {
  private readonly logger = new Logger(SaudeService.name);

  constructor(
    @Inject(SERVICO) private readonly servico: Servico,
    @Inject(CONFIGURACAO) private readonly configuracao: Pick<Configuracao, 'APP_VERSION'>,
    @Inject(POOL_PG) private readonly banco: ConsultaBanco,
    @Inject(REDIS) private readonly redis: PingRedis,
    private readonly estado: EstadoProcesso,
    /** Só na API (módulo Master); null no worker. */
    @Optional()
    @Inject(POOL_PLATAFORMA)
    private readonly bancoPlataforma: ConsultaBanco | null = null,
    /** Só no worker (publicador do outbox); null na API. */
    @Optional()
    @Inject(POOL_SISTEMA)
    private readonly bancoSistema: ConsultaBanco | null = null,
  ) {}

  vivo(): SaudeVivoResposta {
    return { status: 'ok', servico: this.servico, versao: this.configuracao.APP_VERSION };
  }

  async pronto(): Promise<SaudeProntoResposta> {
    const [postgres, redis] = await Promise.all([
      this.medir('postgres', () =>
        Promise.all([
          this.banco.query('select 1'),
          this.bancoPlataforma?.query('select 1'),
          this.bancoSistema?.query('select 1'),
        ]),
      ),
      this.medir('redis', () => this.redis.ping()),
    ]);
    const encerrando = this.estado.encerrando;
    const pronto = !encerrando && postgres.status === 'ok' && redis.status === 'ok';
    return {
      status: pronto ? 'ok' : 'falha',
      servico: this.servico,
      versao: this.configuracao.APP_VERSION,
      encerrando,
      dependencias: { postgres, redis },
    };
  }

  private async medir(nome: string, verificar: () => Promise<unknown>): Promise<EstadoDependencia> {
    const inicio = performance.now();
    const latencia = () => Math.round(performance.now() - inicio);
    try {
      await comTempoLimite(verificar(), TEMPO_LIMITE_VERIFICACAO_MS);
      return { status: 'ok', latenciaMs: latencia() };
    } catch (erro) {
      // Só o tipo do erro: a mensagem pode trazer endereço ou credencial.
      this.logger.warn(`dependência indisponível: ${nome} (${nomeDoErro(erro)})`);
      return { status: 'falha', latenciaMs: latencia() };
    }
  }
}

async function comTempoLimite<T>(promessa: Promise<T>, ms: number): Promise<T> {
  let temporizador: NodeJS.Timeout | undefined;
  const limite = new Promise<never>((_, rejeitar) => {
    temporizador = setTimeout(() => rejeitar(new Error('tempo_limite')), ms);
  });
  try {
    return await Promise.race([promessa, limite]);
  } finally {
    clearTimeout(temporizador);
  }
}

function nomeDoErro(erro: unknown): string {
  if (erro instanceof Error) {
    const codigo = (erro as Error & { code?: unknown }).code;
    return typeof codigo === 'string'
      ? codigo
      : erro.message === 'tempo_limite'
        ? 'tempo_limite'
        : erro.name;
  }
  return 'desconhecido';
}
