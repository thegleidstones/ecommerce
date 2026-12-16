import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { semear } from '../src/infra/banco/semente/semente.js';

export interface BancoE2E {
  urlApp: string;
  urlPlataforma: string;
  urlSistema: string;
  urlMigrador: string;
  urlLogin: string;
}

declare module 'vitest' {
  export interface ProvidedContext {
    bancoE2E: BancoE2E;
  }
}

const SENHAS = {
  APP_DB_PASSWORD: 'app_e2e',
  MIGRATOR_DB_PASSWORD: 'migrador_e2e',
  PLATAFORMA_DB_PASSWORD: 'plataforma_e2e',
  SISTEMA_DB_PASSWORD: 'sistema_e2e',
  LOGIN_LOJISTA_DB_PASSWORD: 'login_lojista_e2e',
};

/**
 * Banco dos testes e2e: um Postgres novo no Testcontainers, com o MESMO script de papéis do compose
 * (infra/postgres/init), as migrações aplicadas pelo "migrador" e a semente gravada pelos papéis reais.
 * Para usar um banco já no ar (com os papéis criados), defina E2E_DATABASE_URL, E2E_PLATAFORMA_DATABASE_URL,
 * E2E_SISTEMA_DATABASE_URL, E2E_MIGRATOR_DATABASE_URL e E2E_LOGIN_DATABASE_URL.
 */
export default async function prepararBanco(projeto: TestProject): Promise<() => Promise<void>> {
  let container: StartedPostgreSqlContainer | undefined;
  let banco: BancoE2E;

  if (process.env.E2E_DATABASE_URL) {
    banco = {
      urlApp: process.env.E2E_DATABASE_URL,
      urlPlataforma: obrigatoria('E2E_PLATAFORMA_DATABASE_URL'),
      urlSistema: obrigatoria('E2E_SISTEMA_DATABASE_URL'),
      urlMigrador: obrigatoria('E2E_MIGRATOR_DATABASE_URL'),
      urlLogin: obrigatoria('E2E_LOGIN_DATABASE_URL'),
    };
  } else {
    container = await new PostgreSqlContainer('postgres:18.7-alpine')
      .withDatabase('ecommerce')
      .withUsername('postgres')
      .withPassword('postgres_e2e')
      .withEnvironment(SENHAS)
      .withCopyDirectoriesToContainer([
        {
          source: fileURLToPath(new URL('../../../infra/postgres/init', import.meta.url)),
          target: '/docker-entrypoint-initdb.d',
        },
      ])
      .start();
    const url = (usuario: string, senha: string) =>
      `postgres://${usuario}:${senha}@${container!.getHost()}:${container!.getPort()}/ecommerce`;
    banco = {
      urlApp: url('app', SENHAS.APP_DB_PASSWORD),
      urlPlataforma: url('plataforma', SENHAS.PLATAFORMA_DB_PASSWORD),
      urlSistema: url('sistema', SENHAS.SISTEMA_DB_PASSWORD),
      urlMigrador: url('migrador', SENHAS.MIGRATOR_DB_PASSWORD),
      urlLogin: url('login_lojista', SENHAS.LOGIN_LOJISTA_DB_PASSWORD),
    };
  }

  const poolMigrador = new pg.Pool({ connectionString: banco.urlMigrador, max: 1 });
  try {
    await migrate(drizzle({ client: poolMigrador }), {
      migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)),
      migrationsTable: '__migracoes',
      migrationsSchema: 'public',
    });
  } finally {
    await poolMigrador.end();
  }

  await semear({
    urlApp: banco.urlApp,
    urlPlataforma: banco.urlPlataforma,
    urlLogin: banco.urlLogin,
    ambiente: 'test',
    hostsExtras: container ? [container.getHost()] : [],
  });

  projeto.provide('bancoE2E', banco);
  return async () => {
    await container?.stop();
  };
}

function obrigatoria(nome: string): string {
  const valor = process.env[nome];
  if (!valor) throw new Error(`Defina ${nome} para usar um banco já no ar nos testes e2e.`);
  return valor;
}
