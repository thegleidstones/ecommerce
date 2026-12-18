import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { type Job, type JobsOptions, Queue, UnrecoverableError, Worker } from 'bullmq';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { VarredorPedidos } from '../../infra/banco/varredor-pedidos.service.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { erroSaneado } from '../../infra/eventos/despachante-eventos.js';
import { conexaoFila } from '../../infra/filas/filas.module.js';
import {
  dadosJobConciliarLojaSchema,
  FILA_CONCILIACAO,
  NOME_FILA_CONCILIACAO,
  TAREFA_CONCILIAR_LOJA,
  TAREFA_VARRER_CONCILIACAO,
} from '../../infra/filas/filas.js';
import { executarJobDaLoja } from '../../infra/filas/job-da-loja.js';
import {
  ConciliacaoPagamentosService,
  type ResultadoConciliacao,
} from './conciliacao-pagamentos.service.js';
import { FabricasPagamento } from './fabricas-pagamento.js';

/** Fuso do cron da conciliação (as lojas e o Asaas estão no Brasil). */
export const FUSO_CONCILIACAO = 'America/Sao_Paulo';

/** Lojas por provedor e rodada (o teto da função lojas_a_conciliar). */
export const LOTE_LOJAS_CONCILIACAO = 1_000;

/** Dia (AAAA-MM-DD, fuso de São Paulo) que entra no id do job: uma rodada por loja e dia. */
export function diaConciliacao(agora: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: FUSO_CONCILIACAO,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(agora);
}

/** Id determinístico (o BullMQ não aceita ":" em ids próprios). */
export const idJobConciliar = (tenantId: string, provedor: string, agora = new Date()) =>
  `conciliar_${tenantId}_${provedor}_${diaConciliacao(agora)}`;

/**
 * Tarefas agendadas da conciliação (etapa 5, fatia 6a), só no worker:
 *   - um job scheduler do BullMQ dispara `varrer-conciliacao` pelo CONCILIACAO_CRON (fuso de São
 *     Paulo). Com N workers, o scheduler gera uma ocorrência por horário (é o lock).
 *   - a varredura, para cada provedor disponível no ambiente, lista as lojas com pagamento dele na
 *     janela (VarredorPedidos.lojasAConciliar) e enfileira um `conciliar-loja` por loja e provedor,
 *     com id do dia (repetir a varredura no mesmo dia não duplica).
 *   - cada job roda no contexto da loja dele (executarJobDaLoja); a trava no Redis segura duas
 *     réplicas na mesma loja.
 * CONCILIACAO_LIGADA=nao não registra o scheduler nem consome a fila (os e2e chamam direto).
 */
@Injectable()
export class TarefasConciliacao implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger(TarefasConciliacao.name);
  private worker: Worker | null = null;

  constructor(
    @Inject(CONFIGURACAO) private readonly config: Configuracao,
    @Inject(FILA_CONCILIACAO) private readonly fila: Queue,
    private readonly contexto: ContextoRequisicao,
    private readonly varredor: VarredorPedidos,
    private readonly fabricas: FabricasPagamento,
    private readonly conciliacao: ConciliacaoPagamentosService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (this.config.CONCILIACAO_LIGADA === 'nao') {
      this.logger.warn('conciliação diária desligada (CONCILIACAO_LIGADA=nao)');
      // Um scheduler de quando estava ligada geraria jobs que ninguém consome (revisão, B4).
      await this.fila.removeJobScheduler(TAREFA_VARRER_CONCILIACAO).catch(() => undefined);
      return;
    }
    // Upsert: todas as réplicas registram o mesmo scheduler; o horário da última subida vale.
    await this.fila.upsertJobScheduler(
      TAREFA_VARRER_CONCILIACAO,
      { pattern: this.config.CONCILIACAO_CRON, tz: FUSO_CONCILIACAO },
      {
        name: TAREFA_VARRER_CONCILIACAO,
        data: {},
        opts: { attempts: 1, removeOnComplete: true, removeOnFail: { count: 100 } },
      },
    );
    this.worker = new Worker(NOME_FILA_CONCILIACAO, (job) => this.executar(job), {
      connection: conexaoFila(this.config),
      prefix: this.config.FILAS_PREFIXO,
      // Cada job chama o provedor da loja muitas vezes: poucas lojas de cada vez.
      concurrency: 2,
    });
    this.worker.on('failed', (job, erro) => {
      // Só o nome da tarefa e do erro: nunca os dados nem a mensagem.
      if (job) this.logger.warn({ tarefa: job.name, erro: erro.name }, 'tarefa falhou');
    });
    this.worker.on('error', (erro) => this.logger.warn({ erro: erro.name }, 'erro na conciliação'));
  }

  /** Processa um job da fila `conciliacao` (público para os testes). */
  async executar(job: Pick<Job, 'name' | 'data' | 'id'>): Promise<unknown> {
    try {
      switch (job.name) {
        case TAREFA_VARRER_CONCILIACAO:
          return await this.varrer();
        case TAREFA_CONCILIAR_LOJA: {
          const dados = dadosJobConciliarLojaSchema.safeParse(job.data);
          if (!dados.success) throw new UnrecoverableError('tarefa inválida');
          return await executarJobDaLoja(
            this.contexto,
            dados.data,
            job.id ?? null,
            (): Promise<ResultadoConciliacao> =>
              this.conciliacao.conciliarLoja(dados.data.provedor),
          );
        }
        default:
          throw new UnrecoverableError('tarefa desconhecida');
      }
    } catch (erro) {
      // A mensagem vira failedReason no Redis: só o resumo, com o mesmo nome.
      throw erro instanceof UnrecoverableError ? erro : erroSaneado(erro);
    }
  }

  /** Enfileira um job por loja e provedor disponível; devolve quantos por provedor. */
  async varrer(agora = new Date()): Promise<Record<string, number>> {
    const opcoes: JobsOptions = {
      attempts: 3,
      backoff: { type: 'exponential', delay: 60_000 },
      // Guardado por um dia: o id do dia segura a varredura repetida.
      removeOnComplete: { age: 24 * 3600 },
      removeOnFail: { age: 24 * 3600 },
    };
    const contagem: Record<string, number> = {};
    for (const provedor of this.fabricas.disponiveis()) {
      const lojas = await this.varredor.lojasAConciliar(
        provedor,
        this.config.CONCILIACAO_JANELA_DIAS,
        LOTE_LOJAS_CONCILIACAO,
      );
      contagem[provedor] = lojas.length;
      if (lojas.length === 0) continue;
      await this.fila.addBulk(
        lojas.map((tenantId) => ({
          name: TAREFA_CONCILIAR_LOJA,
          data: { tenantId, provedor },
          opts: { ...opcoes, jobId: idJobConciliar(tenantId, provedor, agora) },
        })),
      );
    }
    return contagem;
  }

  /** Antes de fechar os pools: espera as tarefas em andamento terminarem. */
  async beforeApplicationShutdown(): Promise<void> {
    await this.worker?.close();
  }
}
