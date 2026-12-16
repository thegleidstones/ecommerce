import { inject } from 'vitest';

// Cada arquivo de teste e2e usa o banco preparado pelo global-setup.
const banco = inject('bancoE2E');
process.env.DATABASE_URL = banco.urlApp;
process.env.PLATAFORMA_DATABASE_URL = banco.urlPlataforma;
process.env.DB_POOL_MAX ??= '4';
process.env.DB_POOL_PLATAFORMA_MAX ??= '2';
