import { inject } from 'vitest';

// Cada arquivo de teste e2e usa o banco preparado pelo global-setup.
const banco = inject('bancoE2E');
process.env.DATABASE_URL = banco.urlApp;
process.env.PLATAFORMA_DATABASE_URL = banco.urlPlataforma;
process.env.LOGIN_DATABASE_URL = banco.urlLogin;
process.env.SISTEMA_DATABASE_URL = banco.urlSistema;
process.env.DB_POOL_MAX ??= '4';
process.env.DB_POOL_PLATAFORMA_MAX ??= '2';
// O laço do publicador fica desligado: os testes do outbox chamam publicarLote() e controlam a fila
// (um laço de outro arquivo publicaria os eventos no meio do teste).
process.env.OUTBOX_PUBLICADOR = 'desligado';
// Mesma ideia para a expiração dos pedidos: sem scheduler; test/pedidos/expiracao chama direto.
process.env.EXPIRACAO_LIGADA = 'nao';
// E para a conciliação diária: test/pagamentos/conciliacao chama direto.
process.env.CONCILIACAO_LIGADA = 'nao';
// E para a renovação dos tokens de frete: test/frete/melhor-envio chama direto.
process.env.RENOVACAO_FRETE_LIGADA = 'nao';
// E para os e-mails: test/emails chama direto.
process.env.EMAILS_LIGADOS = 'nao';
// Valores só de teste.
process.env.CHAVE_SEGREDOS = 'v1:dGVzdGVzLWUyZS1jaGF2ZS1kby1jb2ZyZS0zMmJ5dGU=';
process.env.CHAVE_HMAC = 'dGVzdGVzLWUyZS1jaGF2ZS1kby1obWFjLTMyYnl0ZXM=';
process.env.CHAVE_VITRINE = 'dGVzdGVzLWUyZS1jaGF2ZS1kYS12aXRyaW5lLTMyYnk=';
process.env.DOMINIO_LOJAS = 'lojas.teste';
process.env.PAINEL_URL = 'http://painel.teste';
process.env.CORS_ORIGINS = 'http://painel.teste';
process.env.MASTER_ORIGINS = 'http://master.teste';
// O worker com o pagamento falso exige o endereço da API (envio do webhook). Os testes que enviam de
// verdade apontam para a app de teste escutando numa porta (test/pagamentos/confirmacao).
process.env.API_URL_INTERNA ??= 'http://api.teste.invalid';
// Filas isoladas por arquivo de teste (e por execução).
process.env.FILAS_PREFIXO = `e2e-${Math.random().toString(36).slice(2, 10)}`;
