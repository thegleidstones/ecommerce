#!/bin/sh
# Cria os papéis do banco. Roda na primeira subida do contêiner, no Testcontainers dos testes e2e.
#   migrador:          dono do schema e das tabelas; só ele roda migrações (etapa separada do deploy).
#   app:               API e worker; sem BYPASSRLS e sem superusuário (RLS sempre vale).
#   plataforma:        só o módulo Master da API; acesso entre lojas apenas onde a política permite.
#   sistema:           publicador do outbox (worker); lê e marca eventos de todas as lojas.
#   login_lojista:     só o módulo de login do lojista na API; executa as funções de credencial
#                      (o "app" não chega aos hashes de senha).
#   resolvedor_acesso: sem login; dono das funções SECURITY DEFINER que resolvem login e vínculos.
#   varredor_pedidos:  sem login; dono das funções SECURITY DEFINER que listam (loja, id) dos pedidos
#                      a expirar e das cobranças a reconsultar (worker, fatia 5 da etapa 4b).
# Nenhum papel é superusuário, ignora RLS, cria papéis ou bancos, nem é membro de outro
# (exceto migrador em resolvedor_acesso e varredor_pedidos, para poder passar a eles a posse das
# funções).
# Privilégios em tabelas NÃO são concedidos por padrão: cada migração concede explicitamente.
set -eu

psql -v ON_ERROR_STOP=1 \
  --username "${POSTGRES_USER}" --dbname "${POSTGRES_DB}" \
  -v db="${POSTGRES_DB}" \
  -v senha_app="${APP_DB_PASSWORD}" \
  -v senha_migrador="${MIGRATOR_DB_PASSWORD}" \
  -v senha_plataforma="${PLATAFORMA_DB_PASSWORD}" \
  -v senha_sistema="${SISTEMA_DB_PASSWORD}" \
  -v senha_login_lojista="${LOGIN_LOJISTA_DB_PASSWORD}" <<'SQL'
CREATE ROLE migrador LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB PASSWORD :'senha_migrador';
CREATE ROLE app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB PASSWORD :'senha_app';
CREATE ROLE plataforma LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB PASSWORD :'senha_plataforma';
CREATE ROLE sistema LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB PASSWORD :'senha_sistema';
CREATE ROLE login_lojista LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB PASSWORD :'senha_login_lojista';
CREATE ROLE resolvedor_acesso NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB;
CREATE ROLE varredor_pedidos NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB;
GRANT resolvedor_acesso TO migrador;
GRANT varredor_pedidos TO migrador;

REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO migrador, app, plataforma, sistema, login_lojista;
-- O migrador de Drizzle roda CREATE SCHEMA IF NOT EXISTS, que exige CREATE no banco.
GRANT CREATE ON DATABASE :"db" TO migrador;

ALTER SCHEMA public OWNER TO migrador;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO app, plataforma, sistema, login_lojista, resolvedor_acesso, varredor_pedidos;

-- Funções novas não ficam executáveis por qualquer papel (padrão do Postgres é PUBLIC).
ALTER DEFAULT PRIVILEGES FOR ROLE migrador REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE resolvedor_acesso REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE varredor_pedidos REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
SQL
