#!/bin/sh
# Cria os papéis do banco. Roda na primeira subida do contêiner e também no CI.
#   migrador: dono do schema; só ele roda migrações (etapa separada do deploy).
#   app:      papel da API e do worker; SEM BYPASSRLS e sem superusuário (RLS sempre vale).
set -eu

psql -v ON_ERROR_STOP=1 \
  --username "${POSTGRES_USER}" --dbname "${POSTGRES_DB}" \
  -v db="${POSTGRES_DB}" \
  -v senha_app="${APP_DB_PASSWORD}" \
  -v senha_migrador="${MIGRATOR_DB_PASSWORD}" <<'SQL'
CREATE ROLE migrador LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB PASSWORD :'senha_migrador';
CREATE ROLE app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB PASSWORD :'senha_app';

REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO migrador, app;

ALTER SCHEMA public OWNER TO migrador;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO app;

-- Tudo que o migrador criar fica acessível ao app (o RLS é que restringe por loja).
ALTER DEFAULT PRIVILEGES FOR ROLE migrador IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app;
ALTER DEFAULT PRIVILEGES FOR ROLE migrador IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO app;
ALTER DEFAULT PRIVILEGES FOR ROLE migrador IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO app;
SQL
