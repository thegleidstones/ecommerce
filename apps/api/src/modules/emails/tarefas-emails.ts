import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { type Job, UnrecoverableError, Worker } from 'bullmq';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { erroSaneado } from '../../infra/eventos/despachante-eventos.js';
import { conexaoFila } from '../../infra/filas/filas.module.js';
import {
  dadosJobEmailPedidoSchema,
  NOME_FILA_EMAILS,
  TAREFA_ENVIAR_EMAIL_PEDIDO,
} from '../../infra/filas/filas.js';
import { executarJobDaLoja } from '../../infra/filas/job-da-loja.js';
import { type DesfechoEmail, EmailsPedidoService } from './emails-pedido.service.js';
import { ErroProvedorEmail } from './provedor-email.js';

/** 12 tentativas a partir de 10 s, dobrando a espera: cerca de 6 h até desistir. */
export const TENTATIVAS_EMAIL = 12;
export const ESPERA_INICIAL_EMAIL_MS = 10_000;

/** O Resend aceita 10 chamadas por segundo por equipe. O limite do BullMQ vale para todas as réplicas. */
const LIMITE_POR_SEGUNDO = 8;

/**
 * Consumidor da fila `emails` (etapa 6, fatia 1), só no worker. EMAILS_LIGADOS=nao não consome: os
 * jobs esperam na fila e, ao religar, os que passaram do prazo são ignorados.
 */
@Injectable()
export class TarefasEmails implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger(TarefasEmails.name);
  private worker: Worker | null = null;

  constructor(
    @Inject(CONFIGURACAO) private readonly config: Configuracao,
    private readonly contexto: ContextoRequisicao,
    private readonly emails: EmailsPedidoService,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.EMAILS_LIGADOS === 'nao') {
      this.logger.warn('envio de e-mails desligado (EMAILS_LIGADOS=nao)');
      return;
    }
    this.worker = new Worker(NOME_FILA_EMAILS, (job) => this.executar(job), {
      connection: conexaoFila(this.config),
      prefix: this.config.FILAS_PREFIXO,
      concurrency: 2,
      limiter: { max: LIMITE_POR_SEGUNDO, duration: 1_000 },
    });
    this.worker.on('failed', (job, erro) => {
      // Só o nome da tarefa e do erro: nunca os dados nem a mensagem.
      if (!job) return;
      this.logger.warn({ tarefa: job.name, erro: erro.name }, 'tarefa falhou');
      if (erro.name === 'UnrecoverableError') void this.encerrarTravado(job);
    });
    this.worker.on('error', (erro) => this.logger.warn({ erro: erro.name }, 'erro nos e-mails'));
  }

  /**
   * O BullMQ desiste sozinho do job que travou vezes demais (worker morto no meio do envio), sem
   * passar por `executar`: sem isto, a linha ficaria `pendente` para sempre.
   */
  async encerrarTravado(job: Pick<Job, 'id' | 'data'>): Promise<void> {
    const dados = dadosJobEmailPedidoSchema.safeParse(job.data);
    if (!dados.success) return;
    const { pedidoId, tipo } = dados.data;
    await executarJobDaLoja(this.contexto, dados.data, job.id ?? null, () =>
      this.emails.desistir(pedidoId, tipo, 'envio_interrompido'),
    ).catch(() => this.logger.warn({ pedidoId, tipo }, 'não gravou a falha do e-mail'));
  }

  /** Processa um job da fila `emails` (público para os testes). */
  async executar(
    job: Pick<Job, 'name' | 'data' | 'id' | 'attemptsMade'> & {
      opts: Pick<Job['opts'], 'attempts'>;
    },
  ): Promise<DesfechoEmail> {
    const dados = dadosJobEmailPedidoSchema.safeParse(job.data);
    if (job.name !== TAREFA_ENVIAR_EMAIL_PEDIDO || !dados.success) {
      throw new UnrecoverableError('tarefa inválida');
    }
    const { pedidoId, tipo } = dados.data;
    return executarJobDaLoja(this.contexto, dados.data, job.id ?? null, async () => {
      try {
        return await this.emails.enviar(pedidoId, tipo);
      } catch (erro) {
        // `attemptsMade` conta as tentativas anteriores a esta.
        if (job.attemptsMade + 1 >= (job.opts.attempts ?? 1)) {
          const codigo = erro instanceof ErroProvedorEmail ? erro.codigo : 'erro_interno';
          await this.emails
            .desistir(pedidoId, tipo, codigo)
            .catch(() => this.logger.warn({ pedidoId, tipo }, 'não gravou a falha do e-mail'));
        }
        // A mensagem vira failedReason no Redis: só o resumo, com o mesmo nome.
        throw erroSaneado(erro);
      }
    });
  }

  /** Antes de fechar os pools: espera os envios em andamento terminarem. */
  async beforeApplicationShutdown(): Promise<void> {
    await this.worker?.close();
  }
}
