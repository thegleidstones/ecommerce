// Schemas das tabelas (Drizzle). Toda tabela de dados de loja segue a skill nova-tabela-multitenant
// (tenant_id, política RLS com TO <papel>, grants explícitos e teste de isolamento).
// RLS, políticas, grants, partições e funções ficam na migração custom (drizzle/0001_*.sql).
export * from './acessos-assistidos.js';
export * from './auditoria-loja.js';
export * from './auditoria-plataforma.js';
export * from './credenciais.js';
export * from './membros-loja.js';
export * from './outbox-eventos.js';
export * from './tenants.js';
export * from './usuarios-equipe.js';
export * from './usuarios-lojista.js';
export * from './catalogo.js';
export * from './aparencia.js';
export * from './pedidos.js';
export * from './cobrancas-falsas.js';
export * from './integracoes.js';
export * from './frete.js';
export * from './envios.js';
export * from './emails.js';
export * from './contato-loja.js';
