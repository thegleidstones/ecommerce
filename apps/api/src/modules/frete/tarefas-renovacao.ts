import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { type Job, Queue, UnrecoverableError, Worker } from 'bullmq';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { VarredorPedidos } from '../../infra/banco/varredor-pedidos.service.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { erroSaneado } from '../../infra/eventos/despachante-eventos.js';
import { conexaoFila } from '../../infra/filas/filas.module.js';
import {
  dadosJobReconsultarEnvioSchema,
  dadosJobRenovarIntegracaoSchema,
  FILA_RENOVACAO_FRETE,
  NOME_FILA_RENOVACAO_FRETE,
  TAREFA_RASTREAR_ENVIO,
  TAREFA_RECONSULTAR_ENVIO,
  TAREFA_RENOVAR_INTEGRACAO,
  TAREFA_VARRER_ENVIOS,
  TAREFA_VARRER_RASTREIO,
  TAREFA_VARRER_RENOVACAO,
} from '../../infra/filas/filas.js';
import { executarJobDaLoja } from '../../infra/filas/job-da-loja.js';
import { diaConciliacao, FUSO_CONCILIACAO } from '../pagamentos/tarefas-conciliacao.js';
import { EnviosService } from './envios.service.js';
import { RastreioEnviosService } from './rastreio-envios.service.js';
import { RenovacaoFreteService } from './renovacao-frete.service.js';

/** Integrações por rodada (o teto da função integracoes_a_renovar). */
const LOTE_RENOVACAO = 1_000;
/** Envios por rodada (o teto das funções envios_a_reconsultar e envios_a_rastrear). */
const LOTE_ENVIOS = 1_000;
/** A varredura dos envios roda a cada 5 min. */
export const INTERVALO_VARREDURA_ENVIOS_MS = 5 * 60_000;
/** A varredura do rastreio roda a cada 30 min; cada envio é consultado no máximo uma vez por dia. */
export const INTERVALO_VARREDURA_RASTREIO_MS = 30 * 60_000;
/** Cada envio é reconsultado no máximo uma vez por janela: o id do job leva a janela. */
export const JANELA_RECONSULTA_ENVIO_MS = 15 * 60_000;
export const idJobReconsultarEnvio = (envioId: string, agora = Date.now()) =>
  `reconsultar_envio_${envioId}_${Math.floor(agora / JANELA_RECONSULTA_ENVIO_MS)}`;

/**
 * Renovação diária dos tokens de frete (etapa 5, fatia 8a), só no worker, no padrão da conciliação:
 * o job scheduler do BullMQ (RENOVACAO_FRETE_CRON, fuso de São Paulo) é o lock com N workers; a
 * varredura lista as integrações que vencem em menos de 10 dias e enfileira um job por integração,
 * com id do dia. Na mesma fila, um segundo scheduler (`varrer-envios`, a cada 5 min; etapa 5, fatia
 * 8d) reconsulta as etiquetas em compra ou cancelamento sem conclusão há 15 min, um job por envio.
 * Um terceiro (`varrer-rastreio`, a cada 30 min; fatia 8e) consulta os envios em trânsito sem consulta
 * há 24 h: cobre aviso perdido e código de rastreio que chega depois da postagem.
 * RENOVACAO_FRETE_LIGADA=nao não registra os schedulers nem consome a fila (os e2e chamam direto).
 */
@Injectable()
export class TarefasRenovacao implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger(TarefasRenovacao.name);
  private worker: Worker | null = null;

  constructor(
    @Inject(CONFIGURACAO) private readonly config: Configuracao,
    @Inject(FILA_RENOVACAO_FRETE) private readonly fila: Queue,
    private readonly contexto: ContextoRequisicao,
    private readonly varredor: VarredorPedidos,
    private readonly renovacao: RenovacaoFreteService,
    private readonly envios: EnviosService,
    private readonly rastreio: RastreioEnviosService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (this.config.RENOVACAO_FRETE_LIGADA === 'nao') {
      this.logger.warn('renovação dos tokens de frete desligada (RENOVACAO_FRETE_LIGADA=nao)');
      await this.fila.removeJobScheduler(TAREFA_VARRER_RENOVACAO).catch(() => undefined);
      await this.fila.removeJobScheduler(TAREFA_VARRER_ENVIOS).catch(() => undefined);
      await this.fila.removeJobScheduler(TAREFA_VARRER_RASTREIO).catch(() => undefined);
      return;
    }
    await this.fila.upsertJobScheduler(
      TAREFA_VARRER_ENVIOS,
      { every: INTERVALO_VARREDURA_ENVIOS_MS },
      {
        name: TAREFA_VARRER_ENVIOS,
        data: {},
        opts: { attempts: 1, removeOnComplete: true, removeOnFail: { count: 100 } },
      },
    );
    await this.fila.upsertJobScheduler(
      TAREFA_VARRER_RASTREIO,
      { every: INTERVALO_VARREDURA_RASTREIO_MS },
      {
        name: TAREFA_VARRER_RASTREIO,
        data: {},
        opts: { attempts: 1, removeOnComplete: true, removeOnFail: { count: 100 } },
      },
    );
    await this.fila.upsertJobScheduler(
      TAREFA_VARRER_RENOVACAO,
      { pattern: this.config.RENOVACAO_FRETE_CRON, tz: FUSO_CONCILIACAO },
      {
        name: TAREFA_VARRER_RENOVACAO,
        data: {},
        opts: { attempts: 1, removeOnComplete: true, removeOnFail: { count: 100 } },
      },
    );
    this.worker = new Worker(NOME_FILA_RENOVACAO_FRETE, (job) => this.executar(job), {
      connection: conexaoFila(this.config),
      prefix: this.config.FILAS_PREFIXO,
      concurrency: 2,
    });
    this.worker.on('failed', (job, erro) => {
      // Só o nome da tarefa e do erro: nunca os dados nem a mensagem.
      if (job) this.logger.warn({ tarefa: job.name, erro: erro.name }, 'tarefa falhou');
    });
    this.worker.on('error', (erro) => this.logger.warn({ erro: erro.name }, 'erro na renovação'));
  }

  /** Processa um job da fila `renovacao-frete` (público para os testes). */
  async executar(job: Pick<Job, 'name' | 'data' | 'id'>): Promise<unknown> {
    try {
      switch (job.name) {
        case TAREFA_VARRER_RENOVACAO:
          return await this.varrer();
        case TAREFA_VARRER_ENVIOS:
          return await this.varrerEnvios();
        case TAREFA_VARRER_RASTREIO:
          return await this.varrerRastreio();
        case TAREFA_RASTREAR_ENVIO: {
          const dados = dadosJobReconsultarEnvioSchema.safeParse(job.data);
          if (!dados.success) throw new UnrecoverableError('tarefa inválida');
          return await executarJobDaLoja(this.contexto, dados.data, job.id ?? null, () =>
            this.rastreio.rastrear(dados.data.envioId),
          );
        }
        case TAREFA_RECONSULTAR_ENVIO: {
          const dados = dadosJobReconsultarEnvioSchema.safeParse(job.data);
          if (!dados.success) throw new UnrecoverableError('tarefa inválida');
          return await executarJobDaLoja(this.contexto, dados.data, job.id ?? null, () =>
            this.envios.reconsultar(dados.data.envioId),
          );
        }
        case TAREFA_RENOVAR_INTEGRACAO: {
          const dados = dadosJobRenovarIntegracaoSchema.safeParse(job.data);
          if (!dados.success) throw new UnrecoverableError('tarefa inválida');
          return await executarJobDaLoja(this.contexto, dados.data, job.id ?? null, () =>
            this.renovacao.renovar(dados.data.integracaoId),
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

  /** Enfileira um job por integração que vence em breve; devolve quantas. */
  async varrer(agora = new Date()): Promise<number> {
    const integracoes = await this.varredor.integracoesARenovar(LOTE_RENOVACAO);
    if (integracoes.length === 0) return 0;
    await this.fila.addBulk(
      integracoes.map((dados) => ({
        name: TAREFA_RENOVAR_INTEGRACAO,
        data: dados,
        opts: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 60_000 },
          // Guardado por um dia: o id do dia segura a varredura repetida.
          removeOnComplete: { age: 24 * 3600 },
          removeOnFail: { age: 24 * 3600 },
          jobId: `renovar_${dados.tenantId}_${dados.integracaoId}_${diaConciliacao(agora)}`,
        },
      })),
    );
    return integracoes.length;
  }

  /** Enfileira a reconsulta de cada envio sem conclusão; devolve quantos. */
  async varrerEnvios(agora = Date.now()): Promise<number> {
    const aReconsultar = await this.varredor.enviosAReconsultar(LOTE_ENVIOS);
    if (aReconsultar.length === 0) return 0;
    const janelaS = Math.ceil(JANELA_RECONSULTA_ENVIO_MS / 1000);
    await this.fila.addBulk(
      aReconsultar.map((dados) => ({
        name: TAREFA_RECONSULTAR_ENVIO,
        data: dados,
        opts: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 30_000 },
          // Guardado pela janela: o id segura a varredura de cada 5 min.
          removeOnComplete: { age: janelaS },
          removeOnFail: { age: janelaS },
          jobId: idJobReconsultarEnvio(dados.envioId, agora),
        },
      })),
    );
    return aReconsultar.length;
  }

  /** Enfileira a consulta de rastreio de cada envio em trânsito; devolve quantos. */
  async varrerRastreio(agora = new Date()): Promise<number> {
    const aRastrear = await this.varredor.enviosARastrear(LOTE_ENVIOS);
    if (aRastrear.length === 0) return 0;
    await this.fila.addBulk(
      aRastrear.map((dados) => ({
        name: TAREFA_RASTREAR_ENVIO,
        data: dados,
        opts: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 60_000 },
          // Guardado por um dia: o id do dia segura a varredura repetida.
          removeOnComplete: { age: 24 * 3600 },
          removeOnFail: { age: 24 * 3600 },
          jobId: `rastrear_envio_${dados.envioId}_${diaConciliacao(agora)}`,
        },
      })),
    );
    return aRastrear.length;
  }

  /** Antes de fechar os pools: espera as tarefas em andamento terminarem. */
  async beforeApplicationShutdown(): Promise<void> {
    await this.worker?.close();
  }
}
