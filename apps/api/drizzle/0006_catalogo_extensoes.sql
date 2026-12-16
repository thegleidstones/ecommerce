-- Catálogo (decisão 0004): extensões da busca simples e normalização de texto.
--   * As extensões ficam num schema próprio ("extensoes"), não no public: as funções delas são
--     executáveis por PUBLIC e quebrariam a regra (e o teste) "nenhuma função do public é de PUBLIC".
--   * pg_trgm, unaccent e btree_gin são confiáveis (trusted): o migrador cria com CREATE no banco.
--   * f_unaccent é IMMUTABLE (a coluna gerada e o índice exigem) e SECURITY INVOKER. O corpo é todo
--     qualificado (função e dicionário em extensoes), então não depende do search_path de quem chama
--     e não precisa de SET search_path (que impediria a expansão da função na consulta).
--   * Se o dicionário do unaccent mudar, recalcular busca_texto e reindexar produtos_busca_idx.

CREATE SCHEMA IF NOT EXISTS extensoes;
--> statement-breakpoint
REVOKE ALL ON SCHEMA extensoes FROM PUBLIC;
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensoes;
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA extensoes;
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS btree_gin WITH SCHEMA extensoes;
--> statement-breakpoint
-- app consulta com similarity() e o operador de trigramas; nada além de USAGE.
GRANT USAGE ON SCHEMA extensoes TO app;
--> statement-breakpoint
CREATE FUNCTION f_unaccent(texto text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT SECURITY INVOKER
  RETURN extensoes.unaccent('extensoes.unaccent'::regdictionary, texto);
--> statement-breakpoint
REVOKE ALL ON FUNCTION f_unaccent(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION f_unaccent(text) TO app;
