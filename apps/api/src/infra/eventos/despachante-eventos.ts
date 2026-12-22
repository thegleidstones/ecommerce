import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { type Job, UnrecoverableError, Worker } from 'bullmq';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { ContextoRequisicao } from '../contexto/contexto.js';
import { conexaoFila } from '../filas/filas.module.js';
import { dadosJobEventoSchema, NOME_FILA_EVENTOS } from '../filas/filas.js';
import { executarJobDaLoja } from '../filas/job-da-loja.js';
import { resumoDoErro } from '../erros/filtro-excecoes.js';
import { CONSUMIDORES_EVENTOS, type ConsumidorEvento, despachar } from './consumidores.js';

/**
 * Consumidor da fila `eventos` (só no worker): valida o job, abre o contexto da loja do evento e
 * entrega aos consumidores do tipo. Falha esgotada fica nos `failed` da fila, para a tela do Master.
 */
@Injectable()
export class DespachanteEventos implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger(DespachanteEventos.name);
  private worker: Worker | null = null;

  constructor(
    @Inject(CONFIGURACAO) private readonly config: Configuracao,
    private readonly contexto: ContextoRequisicao,
    @Inject(CONSUMIDORES_EVENTOS) private readonly consumidores: readonly ConsumidorEvento[],
  ) {}

  onApplicationBootstrap(): void {
    this.worker = new Worker(NOME_FILA_EVENTOS, (job) => this.executar(job), {
      connection: conexaoFila(this.config),
      prefix: this.config.FILAS_PREFIXO,
      concurrency: 5,
    });
    this.worker.on('failed', (job, erro) => {
      if (!job) return;
      const esgotou =
        erro.name === 'UnrecoverableError' || job.attemptsMade >= (job.opts.attempts ?? 1);
      // Só o tipo do evento e o nome do erro: nunca o objeto do erro nem os dados.
      this.logger.warn({ evento: job.name, erro: erro.name, esgotou }, 'evento falhou');
    });
    this.worker.on('error', (erro) => this.logger.warn({ erro: erro.name }, 'erro no despachante'));
  }

  private async executar(job: Job): Promise<void> {
    const dados = dadosJobEventoSchema.safeParse(job.data);
    // Job malformado não melhora com nova tentativa.
    if (!dados.success) throw new UnrecoverableError('evento inválido');
    try {
      await executarJobDaLoja(this.contexto, dados.data, job.id ?? null, () =>
        despachar(this.consumidores, dados.data),
      );
    } catch (erro) {
      // A mensagem vira failedReason no Redis (30 dias): erro de banco traz parâmetros e detail
      // (CPF, e-mail). Só o resumo segue adiante, com o mesmo nome para a decisão de repetir.
      throw erro instanceof UnrecoverableError ? erro : erroSaneado(erro);
    }
  }

  /** Antes de fechar os pools: espera os eventos em andamento terminarem. */
  async beforeApplicationShutdown(): Promise<void> {
    await this.worker?.close();
  }
}

/** Erro só com o resumo (sem mensagem do banco nem dados), com o mesmo nome. */
export function erroSaneado(erro: unknown): Error {
  const resumo = resumoDoErro(erro);
  const saneado = new Error(
    Object.entries(resumo)
      .map(([k, v]) => `${k}=${v}`)
      .join(' '),
  );
  saneado.name = resumo.tipo ?? 'Error';
  return saneado;
}
