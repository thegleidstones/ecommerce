import { semear } from './semente.js';

// Uso: pnpm --filter @ecommerce/api db:seed (lê DATABASE_URL, PLATAFORMA_DATABASE_URL e LOGIN_DATABASE_URL do .env).
const urlApp = process.env.DATABASE_URL;
const urlPlataforma = process.env.PLATAFORMA_DATABASE_URL;
const urlLogin = process.env.LOGIN_DATABASE_URL;
if (!urlApp || !urlPlataforma || !urlLogin) {
  process.stderr.write(
    'Defina DATABASE_URL, PLATAFORMA_DATABASE_URL e LOGIN_DATABASE_URL para semear.\n',
  );
  process.exit(1);
}

try {
  await semear({ urlApp, urlPlataforma, urlLogin, ambiente: process.env.NODE_ENV });
  process.stdout.write('Semente aplicada: lojas Aurora Modas e Brisa Acessórios.\n');
} catch (erro) {
  // Só o nome e a mensagem nossa: erros do driver podem trazer host ou usuário.
  const mensagem =
    erro instanceof Error && erro.name === 'SementeRecusadaError'
      ? erro.message
      : 'falha ao semear';
  process.stderr.write(`${mensagem}\n`);
  process.exit(1);
}
