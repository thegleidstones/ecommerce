import { type DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfiguracaoModule } from './config/configuracao.module.js';
import type { Configuracao } from './config/configuracao.js';
import { CofreModule } from './infra/auth/cofre.module.js';
import { GuardSomentePublica } from './infra/auth/guard-somente-publica.js';
import { BancoModule } from './infra/banco/banco.module.js';
import { ContextoModule } from './infra/contexto/contexto.module.js';
import { ErrosModule } from './infra/erros/erros.module.js';
import { EventosWorkerModule } from './infra/eventos/eventos-worker.module.js';
import { FilasModule } from './infra/filas/filas.module.js';
import { RedisModule } from './infra/redis/redis.module.js';
import { CatalogoWorkerModule } from './modules/catalogo/catalogo-worker.module.js';
import { EmailAvisoConsumidor } from './modules/emails/email-aviso.consumidor.js';
import { EmailConviteConsumidor } from './modules/emails/email-convite.consumidor.js';
import { EmailPedidoConsumidor } from './modules/emails/email-pedido.consumidor.js';
import { EmailSenhaConsumidor } from './modules/emails/email-senha.consumidor.js';
import { EmailsWorkerModule } from './modules/emails/emails-worker.module.js';
import { EnvioCancelamentoConsumidor } from './modules/frete/envio-cancelamento.consumidor.js';
import { EnvioRastreioConsumidor } from './modules/frete/envio-rastreio.consumidor.js';
import { EnvioSolicitadoConsumidor } from './modules/frete/envio-solicitado.consumidor.js';
import { FreteModule } from './modules/frete/frete.module.js';
import { FreteWorkerModule } from './modules/frete/frete-worker.module.js';
import { IntegracoesModule } from './modules/integracoes/integracoes.module.js';
import { TesteConexaoConsumidor } from './modules/integracoes/teste-conexao.consumidor.js';
import { CobrancaPedidoConsumidor } from './modules/pagamentos/cobranca-pedido.consumidor.js';
import { ConfirmacaoPagamentoConsumidor } from './modules/pagamentos/confirmacao-pagamento.consumidor.js';
import { EstornoPagamentoConsumidor } from './modules/pagamentos/estorno-pagamento.consumidor.js';
import { PagamentosModule } from './modules/pagamentos/pagamentos.module.js';
import { PagamentosWorkerModule } from './modules/pagamentos/pagamentos-worker.module.js';
import { WebhookFalsoConsumidor } from './modules/pagamentos/webhook-falso.consumidor.js';
import { SaudeModule } from './modules/saude/saude.module.js';
import { InvalidacaoLojaConsumidor } from './modules/vitrine/invalidacao-loja.consumidor.js';
import { InvalidacaoVitrineConsumidor } from './modules/vitrine/invalidacao-vitrine.consumidor.js';
import { ResolucaoLojaModule } from './modules/vitrine/resolucao-loja.module.js';

/**
 * Módulo raiz do worker: mesma imagem da API, outro comando (`node dist/worker.js`).
 * Consumidores de filas (BullMQ), publicador do outbox e tarefas agendadas (com lock) entram aqui.
 * Expõe só os health checks por HTTP (guard global: rota sem @Publica responde 403).
 * Jobs rodam com executarJobDaLoja (um contexto por job).
 */
@Module({})
export class WorkerModule {
  static registrar(configuracao: Configuracao): DynamicModule {
    return {
      module: WorkerModule,
      imports: [
        ConfiguracaoModule.registrar(configuracao),
        ContextoModule,
        ErrosModule,
        BancoModule.registrar('worker'),
        RedisModule,
        FilasModule,
        CofreModule,
        SaudeModule.registrar('worker'),
        CatalogoWorkerModule,
        // Expiração dos pedidos (fila `tarefas`, scheduler com lock) e confirmação reaproveitável.
        PagamentosWorkerModule,
        // Renovação diária dos tokens de frete (fila `renovacao-frete`).
        FreteWorkerModule,
        // E-mails do pedido ao comprador, convite, senha e avisos ao lojista (fila `emails`).
        EmailsWorkerModule,
        EventosWorkerModule.registrar(
          [
            InvalidacaoVitrineConsumidor,
            InvalidacaoLojaConsumidor,
            CobrancaPedidoConsumidor,
            WebhookFalsoConsumidor,
            ConfirmacaoPagamentoConsumidor,
            EstornoPagamentoConsumidor,
            TesteConexaoConsumidor,
            EnvioSolicitadoConsumidor,
            EnvioCancelamentoConsumidor,
            EnvioRastreioConsumidor,
            // Por último: a falha de um consumidor repete o evento inteiro.
            EmailPedidoConsumidor,
            EmailConviteConsumidor,
            EmailSenhaConsumidor,
            EmailAvisoConsumidor,
          ],
          [
            PagamentosModule,
            PagamentosWorkerModule,
            FreteModule,
            IntegracoesModule,
            EmailsWorkerModule,
            ResolucaoLojaModule,
          ],
        ),
      ],
      providers: [{ provide: APP_GUARD, useClass: GuardSomentePublica }],
    };
  }
}
