import { opcoesCors } from './infra/http/cors.js';
import { setTimeout as esperar } from 'node:timers/promises';
import type { DynamicModule } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import type { Servico } from '@ecommerce/contratos';
import type { Logger } from 'pino';
import {
  carregarConfiguracao,
  type Configuracao,
  validarConfiguracaoDoServico,
} from './config/configuracao.js';
import { opcoesFastify } from './infra/http/opcoes-fastify.js';
import { registrarPluginsHttp } from './infra/http/plugins.js';
import { criarLogger, LoggerPino } from './infra/logs/logger.js';
import { EstadoProcesso } from './modules/saude/estado-processo.service.js';

/** Sobe a API ou o worker com a mesma base: configuração, logs, HTTP e encerramento gracioso. */
export async function iniciar(
  servico: Servico,
  criarModulo: (configuracao: Configuracao) => DynamicModule,
): Promise<void> {
  const configuracao = validarConfiguracaoDoServico(carregarConfiguracao(), servico);
  const logger = criarLogger(configuracao, servico);

  const adaptador = new FastifyAdapter({
    loggerInstance: logger,
    ...opcoesFastify(configuracao),
  });
  const app = await NestFactory.create<NestFastifyApplication>(
    criarModulo(configuracao),
    adaptador,
    // rawBody: os bytes exatos do corpo entram na assinatura da vitrine (e nos webhooks, 4b).
    { logger: new LoggerPino(logger), rawBody: true },
  );

  if (servico === 'api') await registrarPluginsHttp(app);
  if (servico === 'api' && configuracao.CORS_ORIGINS.length > 0) {
    app.enableCors(opcoesCors(configuracao));
  }

  registrarEncerramento(app, configuracao, logger);
  await app.listen(configuracao.PORT, configuracao.HOST);
  logger.info({ porta: configuracao.PORT }, 'serviço iniciado');
}

function registrarEncerramento(
  app: NestFastifyApplication,
  configuracao: Configuracao,
  logger: Logger,
): void {
  let encerrando = false;
  const encerrar = async (sinal: NodeJS.Signals) => {
    if (encerrando) return;
    encerrando = true;
    logger.info({ sinal }, 'encerramento iniciado');

    const forcar = setTimeout(() => {
      logger.error('encerramento passou do tempo limite; saindo à força');
      process.exit(1);
    }, configuracao.SHUTDOWN_TIMEOUT_MS);
    forcar.unref();

    // 1) Deixa de estar pronto; 2) espera o balanceador perceber; 3) fecha HTTP, banco e Redis.
    app.get(EstadoProcesso).marcarEncerrando();
    await esperar(configuracao.SHUTDOWN_DELAY_MS);
    await app.close();
    clearTimeout(forcar);
    logger.info('encerramento concluído');
    process.exit(0);
  };
  process.once('SIGTERM', (sinal) => void encerrar(sinal));
  process.once('SIGINT', (sinal) => void encerrar(sinal));
}

/** Falha ao subir: registra em JSON na saída de erro, sem detalhes sensíveis, e sai com código 1. */
export function falhaAoIniciar(erro: unknown): never {
  const mensagem = erro instanceof Error ? erro.message : String(erro);
  process.stderr.write(
    `${JSON.stringify({ level: 'fatal', time: new Date().toISOString(), msg: 'falha ao iniciar', erro: mensagem })}\n`,
  );
  process.exit(1);
}
