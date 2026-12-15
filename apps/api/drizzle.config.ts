import { defineConfig } from 'drizzle-kit';

// Migrações rodam como etapa separada do deploy, com o papel "migrador" (nunca o papel da API).
const url = process.env.MIGRATOR_DATABASE_URL;
if (!url) {
  throw new Error('Defina MIGRATOR_DATABASE_URL para gerar ou aplicar migrações.');
}

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/infra/banco/schema/index.ts',
  out: './drizzle',
  dbCredentials: { url },
  migrations: { table: '__migracoes', schema: 'public' },
  strict: true,
  verbose: true,
});
