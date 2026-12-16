import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { carregarConfiguracao } from '../../src/config/configuracao.js';
import { AUTENTICADOR } from '../../src/infra/auth/autenticador.js';
import { CABECALHO_LOJA } from '../../src/infra/auth/guard-lojista.js';
import { opcoesFastify } from '../../src/infra/http/opcoes-fastify.js';
import { AutenticadorFalso, CABECALHO_ATOR_TESTE } from './autenticador-falso.js';

/** A API inteira, com o autenticador falso no lugar do real. */
export async function criarApp(): Promise<NestFastifyApplication> {
  const configuracao = carregarConfiguracao({ ...process.env, LOG_LEVEL: 'silent' });
  const modulo = await Test.createTestingModule({
    imports: [AppModule.registrar(configuracao)],
  })
    .overrideProvider(AUTENTICADOR)
    .useClass(AutenticadorFalso)
    .compile();
  const app = modulo.createNestApplication<NestFastifyApplication>(
    new FastifyAdapter(opcoesFastify(configuracao)),
    { logger: false },
  );
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return app;
}

export function comoEquipe(id: string): Record<string, string> {
  return { [CABECALHO_ATOR_TESTE]: `equipe:${id}` };
}

export function comoLojista(id: string, loja: string): Record<string, string> {
  return { [CABECALHO_ATOR_TESTE]: `lojista:${id}`, [CABECALHO_LOJA]: loja };
}
