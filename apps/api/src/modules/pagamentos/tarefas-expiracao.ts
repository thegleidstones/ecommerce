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
  dadosJobExpirarPedidoSchema,
  dadosJobReconsultarCobrancaSchema,
  FILA_TAREFAS,
  NOME_FILA_TAREFAS,
  TAREFA_EXPIRAR_PEDIDO,
  TAREFA_RECONSULTAR_COBRANCA,
  TAREFA_RECONSULTAR_ESTORNO,
  TAREFA_VARRER_EXPIRADOS,
} from '../../infra/filas/filas.js';
import { executarJobDaLoja } from '../../infra/filas/job-da-loja.js';
import { EstornoPagamentoService } from './estorno-pagamento.service.js';
import { ExpiracaoPedidosService } from './expiracao-pedidos.service.js';

/**
 * Cada cobrança de pedido expirado é reconsultada no máximo uma vez por janela (24 h de reconsulta
 * dão até 48 consultas ao provedor por cobrança). O id do job leva a janela; o job concluído fica
 * guardado até ela acabar, então a varredura de cada minuto não o repete.
 */
export const JANELA_RECONSULTA_MS = 30 * 60_000;

/** Pausa entre rodadas de tentativa de um pedido cuja expiração falhou (em segundos). */
export const PAUSA_FALHA_S = 5 * 60;

/** Ids determinísticos (o BullMQ não aceita ":" em ids próprios). */
export const idJobExpirar = (pedidoId: string) => `expirar_${pedidoId}`;
export const idJobReconsultar = (pagamentoId: string, agora = Date.now()) =>
  `reconsultar_${pagamentoId}_${Math.floor(agora / JANELA_RECONSULTA_MS)}`;
/** Estorno sem confirmação (etapa 5, fatia 5a): uma reconsulta por janela, como a da cobrança. */
export const idJobReconsultarEstorno = (pagamentoId: string, agora = Date.now()) =>
  `reconsultar_estorno_${pagamentoId}_${Math.floor(agora / JANELA_RECONSULTA_MS)}`;

/**
 * Tarefa agendada da expiração (etapa 4b, fatia 5), só no worker:
 *   - um job scheduler do BullMQ dispara `varrer-expirados` a cada EXPIRACAO_INTERVALO_MS. Com N
 *     workers, o scheduler gera uma ocorrência por intervalo (é o lock).
 *   - a varredura lista (loja, id) pelas funções do VarredorPedidos e enfileira um job por pedido
 *     (`expirar-pedido`), por cobrança (`reconsultar-cobranca`) e por estorno sem confirmação
 *     (`reconsultar-estorno`, etapa 5, fatia 5a), com a loja nos dados.
 *   - cada job roda no contexto da loja dele (executarJobDaLoja) e relê tudo sob RLS.
 * EXPIRACAO_LIGADA=nao não registra o scheduler nem consome a fila (os e2e chamam direto).
 */
@Injectable()
export class TarefasExpiracao implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger(TarefasExpiracao.name);
  private worker: Worker | null = null;

  constructor(
    @Inject(CONFIGURACAO) private readonly config: Configuracao,
    @Inject(FILA_TAREFAS) private readonly fila: Queue,
    private readonly contexto: ContextoRequisicao,
    private readonly varredor: VarredorPedidos,
    private readonly expiracao: ExpiracaoPedidosService,
    private readonly estornos: EstornoPagamentoService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (this.config.EXPIRACAO_LIGADA === 'nao') {
      this.logger.warn('expiração de pedidos desligada (EXPIRACAO_LIGADA=nao)');
      return;
    }
    // Upsert: todas as réplicas registram o mesmo scheduler; o intervalo da última subida vale.
    await this.fila.upsertJobScheduler(
      TAREFA_VARRER_EXPIRADOS,
      { every: this.config.EXPIRACAO_INTERVALO_MS },
      {
        name: TAREFA_VARRER_EXPIRADOS,
        data: {},
        opts: { attempts: 1, removeOnComplete: true, removeOnFail: { count: 100 } },
      },
    );
    this.worker = new Worker(NOME_FILA_TAREFAS, (job) => this.executar(job), {
      connection: conexaoFila(this.config),
      prefix: this.config.FILAS_PREFIXO,
      concurrency: 5,
    });
    this.worker.on('failed', (job, erro) => {
      // Só o nome da tarefa e do erro: nunca os dados nem a mensagem.
      if (job) this.logger.warn({ tarefa: job.name, erro: erro.name }, 'tarefa falhou');
    });
    this.worker.on('error', (erro) => this.logger.warn({ erro: erro.name }, 'erro nas tarefas'));
  }

  /** Processa um job da fila `tarefas` (público para os testes). */
  async executar(job: Pick<Job, 'name' | 'data' | 'id'>): Promise<unknown> {
    try {
      switch (job.name) {
        case TAREFA_VARRER_EXPIRADOS:
          return await this.varrer();
        case TAREFA_EXPIRAR_PEDIDO: {
          const dados = dadosJobExpirarPedidoSchema.safeParse(job.data);
          if (!dados.success) throw new UnrecoverableError('tarefa inválida');
          return await executarJobDaLoja(this.contexto, dados.data, job.id ?? null, () =>
            this.expiracao.expirarPedido(dados.data.pedidoId),
          );
        }
        case TAREFA_RECONSULTAR_COBRANCA: {
          const dados = dadosJobReconsultarCobrancaSchema.safeParse(job.data);
          if (!dados.success) throw new UnrecoverableError('tarefa inválida');
          return await executarJobDaLoja(this.contexto, dados.data, job.id ?? null, () =>
            this.expiracao.reconsultarCobranca(dados.data.pagamentoId),
          );
        }
        case TAREFA_RECONSULTAR_ESTORNO: {
          const dados = dadosJobReconsultarCobrancaSchema.safeParse(job.data);
          if (!dados.success) throw new UnrecoverableError('tarefa inválida');
          return await executarJobDaLoja(this.contexto, dados.data, job.id ?? null, () =>
            this.estornos.reconsultar(dados.data.pagamentoId),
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

  /**
   * Enfileira os pedidos vencidos e as cobranças a reconsultar. O BullMQ não duplica um job cujo id
   * ainda existe: um pedido já na fila (ou em nova tentativa) não entra de novo.
   */
  async varrer(): Promise<{ pedidos: number; cobrancas: number; estornos: number }> {
    const lote = this.config.EXPIRACAO_LOTE;
    const [vencidos, aReconsultar, estornos] = await Promise.all([
      this.varredor.pedidosAExpirar(lote),
      this.varredor.cobrancasAReconsultar(lote),
      this.varredor.estornosAReconsultar(lote),
    ]);
    // Concluído, o job do pedido sai da fila. Esgotado, fica guardado por PAUSA_FALHA_S: o id
    // segura a varredura por esse tempo (no máximo 3 chamadas ao provedor a cada 5 min por pedido);
    // depois de LIMITE_SEM_CONSULTA_MS o pedido expira sem consulta (ExpiracaoPedidosService).
    const opcoesPedido: JobsOptions = {
      attempts: 3,
      backoff: { type: 'exponential', delay: 5_000 },
      removeOnComplete: true,
      removeOnFail: { age: PAUSA_FALHA_S },
    };
    const janelaS = Math.ceil(JANELA_RECONSULTA_MS / 1000);
    const opcoesCobranca: JobsOptions = {
      attempts: 3,
      backoff: { type: 'exponential', delay: 5_000 },
      removeOnComplete: { age: janelaS },
      removeOnFail: { age: janelaS },
    };
    const agora = Date.now();
    await this.fila.addBulk([
      ...vencidos.map((p) => ({
        name: TAREFA_EXPIRAR_PEDIDO,
        data: { tenantId: p.tenantId, pedidoId: p.pedidoId },
        opts: { ...opcoesPedido, jobId: idJobExpirar(p.pedidoId) },
      })),
      ...aReconsultar.map((c) => ({
        name: TAREFA_RECONSULTAR_COBRANCA,
        data: { tenantId: c.tenantId, pagamentoId: c.pagamentoId },
        opts: { ...opcoesCobranca, jobId: idJobReconsultar(c.pagamentoId, agora) },
      })),
      ...estornos.map((e) => ({
        name: TAREFA_RECONSULTAR_ESTORNO,
        data: { tenantId: e.tenantId, pagamentoId: e.pagamentoId },
        opts: { ...opcoesCobranca, jobId: idJobReconsultarEstorno(e.pagamentoId, agora) },
      })),
    ]);
    return { pedidos: vencidos.length, cobrancas: aReconsultar.length, estornos: estornos.length };
  }

  /** Antes de fechar os pools: espera as tarefas em andamento terminarem. */
  async beforeApplicationShutdown(): Promise<void> {
    await this.worker?.close();
  }
}
