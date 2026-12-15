import { Global, Inject, Logger, Module, type OnApplicationShutdown } from '@nestjs/common';
import pg from 'pg';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';

export const POOL_PG = Symbol('POOL_PG');

@Global()
@Module({
  providers: [
    {
      provide: POOL_PG,
      inject: [CONFIGURACAO],
      useFactory: (configuracao: Configuracao): pg.Pool => {
        const pool = new pg.Pool({
          connectionString: configuracao.DATABASE_URL,
          max: configuracao.DB_POOL_MAX,
          idleTimeoutMillis: 30_000,
          connectionTimeoutMillis: 5_000,
          application_name: 'ecommerce-api',
        });
        // Sem este ouvinte, um erro numa conexão ociosa derruba o processo.
        pool.on('error', (erro) => {
          new Logger('BancoModule').error(`erro em conexão ociosa do pool: ${erro.name}`);
        });
        return pool;
      },
    },
  ],
  exports: [POOL_PG],
})
export class BancoModule implements OnApplicationShutdown {
  constructor(@Inject(POOL_PG) private readonly pool: pg.Pool) {}

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
