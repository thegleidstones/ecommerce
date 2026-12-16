import fastifyCookie from '@fastify/cookie';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';

/** Plugins do Fastify da API (cookies de sessão). Usado pelo bootstrap e pelos testes e2e. */
export async function registrarPluginsHttp(app: NestFastifyApplication): Promise<void> {
  await app.register(fastifyCookie);
}
