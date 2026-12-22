import fastifyCookie from '@fastify/cookie';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { Configuracao } from '../../config/configuracao.js';
import { opcoesCors } from './cors.js';

/** Cookies de sessão e CORS da API. Usado pelo bootstrap e pelos testes e2e. */
export async function registrarPluginsHttp(
  app: NestFastifyApplication,
  configuracao: Pick<Configuracao, 'CORS_ORIGINS' | 'MASTER_ORIGINS'>,
): Promise<void> {
  await app.register(fastifyCookie);
  if (configuracao.CORS_ORIGINS.length > 0 || configuracao.MASTER_ORIGINS.length > 0) {
    app.enableCors({ delegator: opcoesCors(configuracao) });
  }
}
