import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import type { JobsOptions } from 'bullmq';
import { asc, inArray, isNull, sql } from 'drizzle-orm';
import type pg from 'pg';
import type { Configuracao } from '../../config/configuracao.js';
import { FILA_EVENTOS, type DadosJobEvento } from '../filas/filas.js';
import { POOL_SISTEMA } from './pool-sistema.js';
import { outboxEventos } from './schema/index.js';
import { executarTransacao } from './transacao.js';

/** Só o que o publicador usa da fila (facilita os testes). */
export interface FilaPublicacao {
  addBulk(jobs: { name: string; data: DadosJobEvento; opts?: JobsOptions }[]): Promise<unknown>;
}

export const OPCOES_PUBLICADOR = Symbol('OPCOES_PUBLICADOR');

export interface OpcoesPublicador {
  lote: number;
  intervaloMs: number;
  /** Tempo máximo do envio ao Redis; passou disso, a transação desfaz e o lote fica pendente. */
  tempoLimiteMs: number;
  ligado: boolean;
}

/** Pausa depois de uma falha (Redis ou banco fora do ar), para não insistir em laço. */
const PAUSA_APOS_FALHA_MS = 5_000;

/**
 * Publicador do outbox (decisão 0006), só no worker, com o papel "sistema" (lê os eventos de
 * todas as lojas e só altera publicado_em).
 *
 * Cada lote roda numa transação: `FOR UPDATE SKIP LOCKED` (outra réplica pula as linhas travadas),
 * envio à fila com jobId = id do evento e marcação de publicado_em. Se o Redis falha, a transação
 * desfaz e o lote continua pendente. Se o COMMIT falha depois do envio, o lote sai de novo: o jobId
 * evita o job duplicado enquanto ele existir, e os consumidores são idempotentes.
 *
 * Sem ordem estrita entre lotes e réplicas: os consumidores são guardados pelo estado.
 */
@Injectable()
export class PublicadorOutbox implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger(PublicadorOutbox.name);
  private parando = false;
  private laco: Promise<void> | null = null;
  private acordar: (() => void) | null = null;

  constructor(
    @Inject(POOL_SISTEMA) private readonly pool: pg.Pool | null,
    @Inject(FILA_EVENTOS) private readonly fila: FilaPublicacao,
    @Inject(OPCOES_PUBLICADOR) private readonly opcoes: OpcoesPublicador,
  ) {
    if (!pool) {
      throw new Error('SISTEMA_DATABASE_URL não configurada: o worker não pode publicar o outbox.');
    }
  }

  /** Lê um lote pendente, envia à fila e marca como publicado. Devolve quantos saíram. */
  async publicarLote(): Promise<number> {
    return executarTransacao(this.pool!, null, async (tx) => {
      const lote = await tx
        .select()
        .from(outboxEventos)
        .where(isNull(outboxEventos.publicadoEm))
        .orderBy(asc(outboxEventos.criadoEm))
        .limit(this.opcoes.lote)
        .for('update', { skipLocked: true });
      if (lote.length === 0) return 0;

      await comTempoLimite(
        this.fila.addBulk(
          lote.map((evento) => ({
            name: evento.tipo,
            data: {
              tenantId: evento.tenantId,
              eventoId: evento.id,
              tipo: evento.tipo,
              agregadoId: evento.agregadoId,
              dados: evento.dados,
            },
            opts: { jobId: evento.id },
          })),
        ),
        this.opcoes.tempoLimiteMs,
      );

      await tx
        .update(outboxEventos)
        .set({ publicadoEm: sql`now()` })
        .where(
          inArray(
            outboxEventos.id,
            lote.map((evento) => evento.id),
          ),
        );
      return lote.length;
    });
  }

  onApplicationBootstrap(): void {
    if (!this.opcoes.ligado) {
      this.logger.warn('publicador do outbox desligado (OUTBOX_PUBLICADOR=desligado)');
      return;
    }
    this.laco = this.rodar();
  }

  /** Antes de fechar os pools e as filas: termina o lote em andamento e para. */
  async beforeApplicationShutdown(): Promise<void> {
    this.parando = true;
    this.acordar?.();
    await this.laco;
  }

  private async rodar(): Promise<void> {
    while (!this.parando) {
      let pausa = 0;
      try {
        const publicados = await this.publicarLote();
        if (publicados < this.opcoes.lote) pausa = this.opcoes.intervaloMs;
      } catch (erro) {
        // Só o tipo do erro: a mensagem pode trazer endereço ou credencial.
        this.logger.warn({ erro: nomeDoErro(erro) }, 'falha ao publicar o outbox');
        pausa = PAUSA_APOS_FALHA_MS;
      }
      if (pausa > 0 && !this.parando) await this.esperar(pausa);
    }
  }

  /** Pausa que o encerramento interrompe. */
  private esperar(ms: number): Promise<void> {
    return new Promise<void>((resolver) => {
      const temporizador = setTimeout(resolver, ms);
      this.acordar = () => {
        clearTimeout(temporizador);
        resolver();
      };
    }).finally(() => {
      this.acordar = null;
    });
  }
}

/** Opções do publicador a partir da configuração do worker. */
export function opcoesPublicador(configuracao: Configuracao): OpcoesPublicador {
  return {
    lote: configuracao.OUTBOX_LOTE,
    intervaloMs: configuracao.OUTBOX_INTERVALO_MS,
    tempoLimiteMs: 5_000,
    ligado: configuracao.OUTBOX_PUBLICADOR === 'ligado',
  };
}

export class TempoLimitePublicacaoError extends Error {
  constructor() {
    super('A fila não respondeu a tempo.');
    this.name = 'TempoLimitePublicacaoError';
  }
}

/** Espera a fila só até o limite. O comando já enviado ao Redis ainda pode valer. */
export async function comTempoLimite<T>(promessa: Promise<T>, ms: number): Promise<T> {
  let temporizador: NodeJS.Timeout | undefined;
  const limite = new Promise<never>((_, rejeitar) => {
    temporizador = setTimeout(() => rejeitar(new TempoLimitePublicacaoError()), ms);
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
    return typeof codigo === 'string' ? codigo : erro.name;
  }
  return 'desconhecido';
}
