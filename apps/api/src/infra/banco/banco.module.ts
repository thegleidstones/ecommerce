import {
  type DynamicModule,
  Inject,
  Logger,
  Module,
  type OnApplicationShutdown,
  type Provider,
} from '@nestjs/common';
import type { Servico } from '@ecommerce/contratos';
import pg from 'pg';
import { CONFIGURACAO, type Configuracao } from '../../config/configuracao.js';
import { BancoLoja } from './banco-loja.service.js';
import { POOL_PG } from './pool-app.js';
import { POOL_LOGIN } from './pool-login.js';
import { POOL_PLATAFORMA } from './pool-plataforma.js';
import { POOL_SISTEMA } from './pool-sistema.js';
import { ResolvedorAcesso } from './resolvedor-acesso.service.js';
import { VarredorPedidos } from './varredor-pedidos.service.js';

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
 * via BancoPlataforma) e "login_lojista" (só as funções de credencial, via CredenciaisLojista).
 * No worker, "sistema" (publicador do outbox e destinatários dos e-mails ao lojista) no lugar de "plataforma" e "login_lojista".
 * Total de conexões = réplicas da API × (DB_POOL_MAX + DB_POOL_PLATAFORMA_MAX + DB_POOL_LOGIN_MAX)
 * + réplicas do worker × (DB_POOL_MAX + DB_POOL_SISTEMA_MAX).
 *
 * A API ignora SISTEMA_DATABASE_URL e o worker ignora PLATAFORMA_ e LOGIN_DATABASE_URL, mesmo quando
 * o ambiente as traz (o .env de desenvolvimento é um só): cada papel só existe no serviço dele.
 */
function provedores(servico: Servico): Provider[] {
  return [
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
        servico === 'api' && configuracao.PLATAFORMA_DATABASE_URL
          ? criarPool(
              configuracao.PLATAFORMA_DATABASE_URL,
              configuracao.DB_POOL_PLATAFORMA_MAX,
              'ecommerce-api-plataforma',
            )
          : null,
    },
    {
      provide: POOL_LOGIN,
      inject: [CONFIGURACAO],
      useFactory: (configuracao: Configuracao): pg.Pool | null =>
        servico === 'api' && configuracao.LOGIN_DATABASE_URL
          ? criarPool(
              configuracao.LOGIN_DATABASE_URL,
              configuracao.DB_POOL_LOGIN_MAX,
              'ecommerce-api-login',
            )
          : null,
    },
    {
      provide: POOL_SISTEMA,
      inject: [CONFIGURACAO],
      useFactory: (configuracao: Configuracao): pg.Pool | null =>
        servico === 'worker' && configuracao.SISTEMA_DATABASE_URL
          ? criarPool(
              configuracao.SISTEMA_DATABASE_URL,
              configuracao.DB_POOL_SISTEMA_MAX,
              'ecommerce-worker-sistema',
            )
          : null,
    },
    BancoLoja,
    ResolvedorAcesso,
    VarredorPedidos,
  ];
}

@Module({})
export class BancoModule implements OnApplicationShutdown {
  static registrar(servico: Servico): DynamicModule {
    return {
      module: BancoModule,
      global: true,
      providers: provedores(servico),
      exports: [
        POOL_PG,
        POOL_PLATAFORMA,
        POOL_LOGIN,
        POOL_SISTEMA,
        BancoLoja,
        ResolvedorAcesso,
        VarredorPedidos,
      ],
    };
  }

  constructor(
    @Inject(POOL_PG) private readonly pool: pg.Pool,
    @Inject(POOL_PLATAFORMA) private readonly poolPlataforma: pg.Pool | null,
    @Inject(POOL_LOGIN) private readonly poolLogin: pg.Pool | null,
    @Inject(POOL_SISTEMA) private readonly poolSistema: pg.Pool | null,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await Promise.all([
      this.pool.end(),
      this.poolPlataforma?.end(),
      this.poolLogin?.end(),
      this.poolSistema?.end(),
    ]);
  }
}
