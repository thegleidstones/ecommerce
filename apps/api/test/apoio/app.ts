import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test, type TestingModuleBuilder } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { carregarConfiguracao } from '../../src/config/configuracao.js';
import { AUTENTICADOR } from '../../src/infra/auth/autenticador.js';
import { CABECALHO_LOJA } from '../../src/infra/auth/guard-lojista.js';
import { opcoesFastify } from '../../src/infra/http/opcoes-fastify.js';
import { registrarPluginsHttp } from '../../src/infra/http/plugins.js';
import { AutenticadorFalso, CABECALHO_ATOR_TESTE } from './autenticador-falso.js';

/** Origens liberadas nos testes (CORS_ORIGINS e MASTER_ORIGINS do setup-ambiente). */
export const ORIGEM_PAINEL = 'http://painel.teste';
export const ORIGEM_MASTER = 'http://master.teste';

/** A origem que a rota aceita, para os testes que percorrem todas. */
export function origemDaRota(caminho: string): string {
  return caminho.startsWith('/master/') ? ORIGEM_MASTER : ORIGEM_PAINEL;
}

/**
 * A API inteira. Por padrão com o autenticador falso no lugar do real (cabeçalho x-teste-ator);
 * `{ autenticadorReal: true }` usa as sessões de verdade (cookies e Redis). `ajustar` troca
 * provedores antes de compilar (ex.: outro PROVEDOR_PAGAMENTO).
 */
export async function criarApp(
  opcoes: { autenticadorReal?: boolean; ajustar?: (construtor: TestingModuleBuilder) => void } = {},
): Promise<NestFastifyApplication> {
  const configuracao = carregarConfiguracao({ ...process.env, LOG_LEVEL: 'silent' });
  const construtor = Test.createTestingModule({ imports: [AppModule.registrar(configuracao)] });
  if (!opcoes.autenticadorReal) {
    construtor.overrideProvider(AUTENTICADOR).useClass(AutenticadorFalso);
  }
  opcoes.ajustar?.(construtor);
  const modulo = await construtor.compile();
  const app = modulo.createNestApplication<NestFastifyApplication>(
    new FastifyAdapter(opcoesFastify(configuracao)),
    { logger: false, rawBody: true },
  );
  await registrarPluginsHttp(app, configuracao);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return app;
}

export function comoEquipe(id: string): Record<string, string> {
  return { [CABECALHO_ATOR_TESTE]: `equipe:${id}`, origin: ORIGEM_MASTER };
}

export function comoLojista(id: string, loja: string): Record<string, string> {
  return { [CABECALHO_ATOR_TESTE]: `lojista:${id}`, [CABECALHO_LOJA]: loja, origin: ORIGEM_PAINEL };
}
