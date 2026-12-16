import { inject } from 'vitest';

// Cada arquivo de teste e2e usa o banco preparado pelo global-setup.
const banco = inject('bancoE2E');
process.env.DATABASE_URL = banco.urlApp;
process.env.PLATAFORMA_DATABASE_URL = banco.urlPlataforma;
process.env.LOGIN_DATABASE_URL = banco.urlLogin;
process.env.DB_POOL_MAX ??= '4';
process.env.DB_POOL_PLATAFORMA_MAX ??= '2';
// Valores só de teste.
process.env.CHAVE_SEGREDOS = 'v1:dGVzdGVzLWUyZS1jaGF2ZS1kby1jb2ZyZS0zMmJ5dGU=';
process.env.CHAVE_HMAC = 'dGVzdGVzLWUyZS1jaGF2ZS1kby1obWFjLTMyYnl0ZXM=';
process.env.CHAVE_VITRINE = 'dGVzdGVzLWUyZS1jaGF2ZS1kYS12aXRyaW5lLTMyYnk=';
process.env.DOMINIO_LOJAS = 'lojas.teste';
process.env.PAINEL_URL = 'http://painel.teste';
process.env.CORS_ORIGINS = 'http://painel.teste,http://master.teste';
// Filas isoladas por arquivo de teste (e por execução).
process.env.FILAS_PREFIXO = `e2e-${Math.random().toString(36).slice(2, 10)}`;
