import { Global, Inject, Logger, Module, type OnApplicationShutdown } from '@nestjs/common';
import pg from 'pg';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { BancoLoja } from './banco-loja.service.js';
import { POOL_PG } from './pool-app.js';
import { POOL_PLATAFORMA } from './pool-plataforma.js';
import { ResolvedorAcesso } from './resolvedor-acesso.service.js';

export { POOL_PG };

function criarPool(url: string, max: number, nome: string): pg.Pool {
  const pool = new pg.Pool({
    connectionString: url,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    application_name: nome,
  });
  // Sem este ouvinte, um erro numa conexão ociosa derruba o processo.
  pool.on('error', (erro) => {
    new Logger('BancoModule').error(`erro em conexão ociosa do pool ${nome}: ${erro.name}`);
  });
  return pool;
}

/**
 * Pools do Postgres: "app" (todos os módulos, via BancoLoja) e "plataforma" (só o módulo Master,
 * via BancoPlataforma). Total de conexões = réplicas × (DB_POOL_MAX + DB_POOL_PLATAFORMA_MAX).
 */
@Global()
@Module({
  providers: [
    {
      provide: POOL_PG,
      inject: [CONFIGURACAO],
      useFactory: (configuracao: Configuracao): pg.Pool =>
        criarPool(configuracao.DATABASE_URL, configuracao.DB_POOL_MAX, 'ecommerce-api'),
    },
    {
      provide: POOL_PLATAFORMA,
      inject: [CONFIGURACAO],
      useFactory: (configuracao: Configuracao): pg.Pool | null =>
        configuracao.PLATAFORMA_DATABASE_URL
          ? criarPool(
              configuracao.PLATAFORMA_DATABASE_URL,
              configuracao.DB_POOL_PLATAFORMA_MAX,
              'ecommerce-api-plataforma',
            )
          : null,
    },
    BancoLoja,
    ResolvedorAcesso,
  ],
  exports: [POOL_PG, POOL_PLATAFORMA, BancoLoja, ResolvedorAcesso],
})
export class BancoModule implements OnApplicationShutdown {
  constructor(
    @Inject(POOL_PG) private readonly pool: pg.Pool,
    @Inject(POOL_PLATAFORMA) private readonly poolPlataforma: pg.Pool | null,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await Promise.all([this.pool.end(), this.poolPlataforma?.end()]);
  }
}
