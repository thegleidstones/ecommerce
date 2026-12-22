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
  dadosJobEmailAvisoSchema,
  dadosJobEmailConviteSchema,
  dadosJobEmailPedidoSchema,
  dadosJobEmailRedefinicaoSchema,
  dadosJobEmailSenhaAlteradaSchema,
  NOME_FILA_EMAILS,
  TAREFA_ENVIAR_EMAIL_AVISO,
  TAREFA_ENVIAR_EMAIL_CONVITE,
  TAREFA_ENVIAR_EMAIL_PEDIDO,
  TAREFA_ENVIAR_EMAIL_REDEFINICAO,
  TAREFA_ENVIAR_EMAIL_SENHA_ALTERADA,
} from '../../infra/filas/filas.js';
import { executarJobDaLoja } from '../../infra/filas/job-da-loja.js';
import { EmailsAvisoService } from './emails-aviso.service.js';
import { EmailsConviteService } from './emails-convite.service.js';
import { type DesfechoEmail, EmailsPedidoService } from './emails-pedido.service.js';
import { EmailsSenhaService } from './emails-senha.service.js';
import { ErroProvedorEmail } from './provedor-email.js';

/** 12 tentativas a partir de 10 s, dobrando a espera: cerca de 6 h até desistir. */
export const TENTATIVAS_EMAIL = 12;
export const ESPERA_INICIAL_EMAIL_MS = 10_000;

/** O Resend aceita 10 chamadas por segundo por equipe. O limite do BullMQ vale para todas as réplicas. */
const LIMITE_POR_SEGUNDO = 8;

/** Um job válido da fila, já ligado ao serviço do seu tipo. */
interface Envio {
  dados: { tenantId: string };
  /** Só ids e tipo, para o log. */
  registro: Record<string, string>;
  enviar(): Promise<DesfechoEmail>;
  desistir(codigo: string): Promise<void> | void;
}

/**
 * Consumidor da fila `emails` (etapa 6), só no worker. EMAILS_LIGADOS=nao não consome: os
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
    private readonly convites: EmailsConviteService,
    private readonly senhas: EmailsSenhaService,
    private readonly avisos: EmailsAvisoService,
  ) {}

  /** Tarefa desconhecida ou dados fora do formato: null. */
  private ler({ name, data }: Pick<Job, 'name' | 'data'>): Envio | null {
    switch (name) {
      case TAREFA_ENVIAR_EMAIL_PEDIDO: {
        const dados = dadosJobEmailPedidoSchema.safeParse(data).data;
        if (!dados) return null;
        const { pedidoId, tipo } = dados;
        return {
          dados,
          registro: { pedidoId, tipo },
          enviar: () => this.emails.enviar(pedidoId, tipo),
          desistir: (codigo) => this.emails.desistir(pedidoId, tipo, codigo),
        };
      }
      case TAREFA_ENVIAR_EMAIL_CONVITE: {
        const dados = dadosJobEmailConviteSchema.safeParse(data).data;
        if (!dados) return null;
        const { conviteId } = dados;
        return {
          dados,
          registro: { conviteId },
          enviar: () => this.convites.enviar(conviteId),
          desistir: (codigo) => this.convites.desistir(conviteId, codigo),
        };
      }
      case TAREFA_ENVIAR_EMAIL_REDEFINICAO: {
        const dados = dadosJobEmailRedefinicaoSchema.safeParse(data).data;
        if (!dados) return null;
        const { redefinicaoId } = dados;
        return {
          dados,
          registro: { redefinicaoId },
          enviar: () => this.senhas.enviarRedefinicao(redefinicaoId),
          desistir: (codigo) => this.senhas.desistir('redefinir_senha', redefinicaoId, codigo),
        };
      }
      case TAREFA_ENVIAR_EMAIL_SENHA_ALTERADA: {
        const dados = dadosJobEmailSenhaAlteradaSchema.safeParse(data).data;
        if (!dados) return null;
        const { usuarioId, eventoId } = dados;
        return {
          dados,
          registro: { usuarioId, eventoId },
          enviar: () => this.senhas.enviarSenhaAlterada(usuarioId, eventoId),
          desistir: (codigo) => this.senhas.desistir('senha_alterada', eventoId, codigo),
        };
      }
      case TAREFA_ENVIAR_EMAIL_AVISO: {
        const dados = dadosJobEmailAvisoSchema.safeParse(data).data;
        if (!dados) return null;
        const { eventoId, usuarioId, aviso, alvoId } = dados;
        return {
          dados,
          registro: { eventoId, usuarioId, aviso, alvoId },
          enviar: () => this.avisos.enviar(dados),
          desistir: (codigo) => this.avisos.desistir(dados, codigo),
        };
      }
      default:
        return null;
    }
  }

  private async desistir(envio: Envio, codigo: string): Promise<void> {
    try {
      await envio.desistir(codigo);
    } catch {
      this.logger.warn(envio.registro, 'não gravou a falha do e-mail');
    }
  }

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
  async encerrarTravado(job: Pick<Job, 'name' | 'id' | 'data'>): Promise<void> {
    const envio = this.ler(job);
    if (!envio) return;
    await executarJobDaLoja(this.contexto, envio.dados, job.id ?? null, () =>
      this.desistir(envio, 'envio_interrompido'),
    );
  }

  /** Processa um job da fila `emails` (público para os testes). */
  async executar(
    job: Pick<Job, 'name' | 'data' | 'id' | 'attemptsMade'> & {
      opts: Pick<Job['opts'], 'attempts'>;
    },
  ): Promise<DesfechoEmail> {
    const envio = this.ler(job);
    if (!envio) throw new UnrecoverableError('tarefa inválida');
    return executarJobDaLoja(this.contexto, envio.dados, job.id ?? null, async () => {
      try {
        return await envio.enviar();
      } catch (erro) {
        // `attemptsMade` conta as tentativas anteriores a esta.
        if (job.attemptsMade + 1 >= (job.opts.attempts ?? 1)) {
          const codigo = erro instanceof ErroProvedorEmail ? erro.codigo : 'erro_interno';
          await this.desistir(envio, codigo);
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
