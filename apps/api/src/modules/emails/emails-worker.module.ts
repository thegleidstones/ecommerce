import { Inject, Logger, Module, type OnApplicationShutdown } from '@nestjs/common';
import { Queue } from 'bullmq';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { DestinatariosLojista } from '../../infra/banco/destinatarios-lojista.service.js';
import { conexaoFila, registrarErrosFila } from '../../infra/filas/filas.module.js';
import { FILA_EMAILS, NOME_FILA_EMAILS } from '../../infra/filas/filas.js';
import { EmailsAvisoService } from './emails-aviso.service.js';
import { EmailsConviteService } from './emails-convite.service.js';
import { EmailsPedidoService } from './emails-pedido.service.js';
import { EmailsSenhaService } from './emails-senha.service.js';
import { EnvioPlataforma } from './envio-plataforma.service.js';
import { PROVEDOR_EMAIL, type ProvedorEmail } from './provedor-email.js';
import { ProvedorEmailFalso } from './provedor-email-falso.js';
import { ProvedorEmailResend } from './provedor-email-resend.js';
import { ESPERA_INICIAL_EMAIL_MS, TarefasEmails, TENTATIVAS_EMAIL } from './tarefas-emails.js';

/**
 * E-mail transacional (etapa 6; decisão 0010), só no worker. Adaptador escolhido por EMAIL_PROVEDOR;
 * a configuração recusa o falso em produção.
 */
@Module({
  providers: [
    {
      provide: FILA_EMAILS,
      inject: [CONFIGURACAO],
      useFactory: (configuracao: Configuracao) =>
        registrarErrosFila(
          new Queue(NOME_FILA_EMAILS, {
            connection: conexaoFila(configuracao),
            prefix: configuracao.FILAS_PREFIXO,
            defaultJobOptions: {
              attempts: TENTATIVAS_EMAIL,
              backoff: { type: 'exponential', delay: ESPERA_INICIAL_EMAIL_MS },
              removeOnComplete: { age: 24 * 3600, count: 10_000 },
              removeOnFail: { age: 7 * 24 * 3600 },
            },
          }),
        ),
    },
    ProvedorEmailFalso,
    {
      provide: PROVEDOR_EMAIL,
      inject: [CONFIGURACAO, ProvedorEmailFalso],
      useFactory: (config: Configuracao, falso: ProvedorEmailFalso): ProvedorEmail => {
        switch (config.EMAIL_PROVEDOR) {
          case 'falso':
            if (config.NODE_ENV === 'production') {
              // Só chega aqui com PERMITIR_ADAPTADORES_FALSOS=sim (compose local de réplicas).
              new Logger(EmailsWorkerModule.name).warn(
                'provedor de e-mail falso em produção (PERMITIR_ADAPTADORES_FALSOS=sim): nenhum e-mail sai',
              );
            }
            return falso;
          case 'resend':
            if (
              !config.RESEND_CHAVE_API ||
              !config.EMAIL_REMETENTE ||
              !config.EMAIL_NOME_PLATAFORMA
            ) {
              throw new Error(
                'Resend sem RESEND_CHAVE_API, EMAIL_REMETENTE ou EMAIL_NOME_PLATAFORMA.',
              );
            }
            return new ProvedorEmailResend({
              url: config.RESEND_URL,
              chaveApi: config.RESEND_CHAVE_API,
              timeoutMs: config.RESEND_TIMEOUT_MS,
              log: new Logger(ProvedorEmailResend.name),
            });
        }
      },
    },
    EmailsPedidoService,
    DestinatariosLojista,
    EnvioPlataforma,
    EmailsConviteService,
    EmailsSenhaService,
    EmailsAvisoService,
    TarefasEmails,
  ],
  exports: [FILA_EMAILS],
})
export class EmailsWorkerModule implements OnApplicationShutdown {
  constructor(@Inject(FILA_EMAILS) private readonly fila: Queue) {}

  async onApplicationShutdown(): Promise<void> {
    await this.fila.close();
  }
}
