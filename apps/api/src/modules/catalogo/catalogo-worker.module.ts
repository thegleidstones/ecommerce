import {
  Inject,
  Injectable,
  Logger,
  Module,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { Worker, type Job } from 'bullmq';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { ContextoRequisicao } from '../../infra/contexto/contexto.js';
import { conexaoFila } from '../../infra/filas/filas.module.js';
import {
  dadosJobImagemSchema,
  NOME_FILA_IMAGENS,
  type TipoJobImagem,
} from '../../infra/filas/filas.js';
import { executarJobDaLoja } from '../../infra/filas/job-da-loja.js';
import { AparenciaWorkerModule } from '../aparencia/aparencia-worker.module.js';
import { ImagensLojaProcessamentoService } from '../aparencia/imagens-loja-processamento.service.js';
import { ImagensProcessamentoService } from './imagens-processamento.service.js';

/**
 * Consumidor da fila de imagens (só no worker): as do produto e as da aparência da loja (jobs com
 * sufixo `-loja`). Um job por vez: o sharp usa muita memória.
 */
@Injectable()
export class ConsumidorImagens implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(ConsumidorImagens.name);
  private worker: Worker | null = null;

  constructor(
    @Inject(CONFIGURACAO) private readonly config: Configuracao,
    private readonly contexto: ContextoRequisicao,
    private readonly imagens: ImagensProcessamentoService,
    private readonly imagensLoja: ImagensLojaProcessamentoService,
  ) {}

  onApplicationBootstrap(): void {
    this.worker = new Worker(NOME_FILA_IMAGENS, (job) => this.executar(job), {
      connection: conexaoFila(this.config),
      prefix: this.config.FILAS_PREFIXO,
      concurrency: 1,
    });
    this.worker.on('failed', (job, erro) => {
      if (!job) return;
      const esgotou =
        erro.name === 'UnrecoverableError' || job.attemptsMade >= (job.opts.attempts ?? 1);
      // Só nome e mensagem curta: nunca o objeto do erro (pode levar requisições assinadas).
      this.logger.warn({ job: job.name, erro: erro.name, esgotou }, 'job de imagem falhou');
      if (esgotou && (job.name === 'processar' || job.name === 'processar-loja')) {
        const dados = dadosJobImagemSchema.safeParse(job.data);
        if (dados.success) {
          const servico = job.name === 'processar' ? this.imagens : this.imagensLoja;
          void executarJobDaLoja(this.contexto, dados.data, job.id ?? null, () =>
            servico.marcarFalha(dados.data),
          ).catch(() => this.logger.warn({ job: job.name }, 'não marcou a falha da imagem'));
        }
      }
    });
    this.worker.on('error', (erro) => this.logger.warn({ erro: erro.name }, 'erro no consumidor'));
  }

  private executar(job: Job): Promise<void> {
    const dados = dadosJobImagemSchema.parse(job.data);
    return executarJobDaLoja(this.contexto, dados, job.id ?? null, () => {
      switch (job.name as TipoJobImagem) {
        case 'processar':
          return this.imagens.processar(dados);
        case 'expirar':
          return this.imagens.expirar(dados);
        case 'apagar':
          return this.imagens.apagar(dados);
        case 'processar-loja':
          return this.imagensLoja.processar(dados);
        case 'expirar-loja':
          return this.imagensLoja.expirar(dados);
        case 'apagar-loja':
          return this.imagensLoja.apagar(dados);
        default:
          return Promise.resolve();
      }
    });
  }

  async onApplicationShutdown(): Promise<void> {
    // Encerramento gracioso: espera os jobs em andamento terminarem.
    await this.worker?.close();
  }
}

/** Parte do catálogo que roda no worker (sem controllers HTTP). */
@Module({
  imports: [AparenciaWorkerModule],
  providers: [ImagensProcessamentoService, ConsumidorImagens],
})
export class CatalogoWorkerModule {}
