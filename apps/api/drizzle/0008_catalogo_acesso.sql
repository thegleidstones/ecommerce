-- Catálogo (decisão 0004): RLS, grants, partições, triggers e índice de busca.
-- Regras (skill nova-tabela-multitenant): RLS ativo e forçado em toda tabela e partição, políticas
-- sempre com TO <papel>, nada concedido por padrão. A matriz de acesso está em
-- apps/api/test/isolamento/banco.e2e.spec.ts.
--   * app: produtos, variações e imagens têm exclusão lógica (sem DELETE). Opções, valores e
--     categorias podem ser apagados: as cascatas chegam só a tabelas de ligação (produto_categorias)
--     e a imagens_produto.opcao_valor_id (SET NULL); valor em uso por variação é RESTRICT.
--   * estoque_movimentacoes: só INSERT e SELECT (imutável), particionada por mês. Nenhuma FK que
--     chega nela tem cascata, e variações nunca são apagadas fisicamente.
--   * plataforma: nenhum acesso ao catálogo até existir rota do Master (com auditoria_plataforma).
--   * Saldo e movimentação mudam juntos só em EstoqueService (regra de lint no-restricted-syntax).

ALTER TABLE produtos ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE produtos FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE variacoes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE variacoes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE opcoes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE opcoes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE opcao_valores ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE opcao_valores FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE variacao_valores ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE variacao_valores FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE categorias ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE categorias FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE produto_categorias ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE produto_categorias FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE imagens_produto ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE imagens_produto FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE estoque_saldos ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE estoque_saldos FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE estoque_movimentacoes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE estoque_movimentacoes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE slug_redirecionamentos ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE slug_redirecionamentos FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- ---------------------------------------------------------------- políticas de loja
-- Mesma política nas tabelas editáveis; o que cada papel pode fazer vem dos GRANTs abaixo.
DO $$
DECLARE
  tabela text;
BEGIN
  FOREACH tabela IN ARRAY ARRAY[
    'produtos', 'variacoes', 'opcoes', 'opcao_valores', 'variacao_valores', 'categorias',
    'produto_categorias', 'imagens_produto', 'estoque_saldos', 'slug_redirecionamentos'
  ] LOOP
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO app
         USING      (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)
         WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      tabela
    );
  END LOOP;
END;
$$;
--> statement-breakpoint
CREATE POLICY tenant_isolation_leitura ON estoque_movimentacoes FOR SELECT TO app
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY tenant_isolation_gravacao ON estoque_movimentacoes FOR INSERT TO app
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint

-- ---------------------------------------------------------------- grants
GRANT SELECT, INSERT, UPDATE ON produtos, variacoes, imagens_produto, estoque_saldos TO app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON opcoes, opcao_valores, categorias TO app;
--> statement-breakpoint
GRANT SELECT, INSERT ON variacao_valores, estoque_movimentacoes TO app;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON produto_categorias, slug_redirecionamentos TO app;
--> statement-breakpoint

-- ---------------------------------------------------------------- updated_at
CREATE TRIGGER produtos_updated_at BEFORE UPDATE ON produtos
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER variacoes_updated_at BEFORE UPDATE ON variacoes
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER opcoes_updated_at BEFORE UPDATE ON opcoes
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER opcao_valores_updated_at BEFORE UPDATE ON opcao_valores
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER categorias_updated_at BEFORE UPDATE ON categorias
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER imagens_produto_updated_at BEFORE UPDATE ON imagens_produto
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER estoque_saldos_updated_at BEFORE UPDATE ON estoque_saldos
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint

-- ---------------------------------------------------------------- busca simples (Postgres)
-- ILIKE '%termo%' e similarity() sobre o texto normalizado, já filtrando pela loja no índice.
CREATE INDEX produtos_busca_idx ON produtos
  USING gin (tenant_id, busca_texto extensoes.gin_trgm_ops);
--> statement-breakpoint

-- ---------------------------------------------------------------- partições das movimentações
-- Mesmo esquema da auditoria_loja: partição padrão e 24 meses a partir do mês da migração; cada
-- partição com RLS forçado e sem privilégio para os papéis da aplicação (acesso só pela mãe).
CREATE TABLE estoque_movimentacoes_padrao PARTITION OF estoque_movimentacoes DEFAULT;
--> statement-breakpoint
DO $$
DECLARE
  inicio date := date_trunc('month', now())::date;
  mes date;
BEGIN
  FOR i IN 0..23 LOOP
    mes := (inicio + make_interval(months => i))::date;
    EXECUTE format(
      'CREATE TABLE %I PARTITION OF estoque_movimentacoes FOR VALUES FROM (%L) TO (%L)',
      format('estoque_movimentacoes_%s', to_char(mes, 'YYYY_MM')), mes, (mes + interval '1 month')::date
    );
  END LOOP;
END;
$$;
--> statement-breakpoint
DO $$
DECLARE
  particao regclass;
BEGIN
  FOR particao IN
    SELECT inhrelid::regclass FROM pg_inherits WHERE inhparent = 'estoque_movimentacoes'::regclass
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', particao);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', particao);
    EXECUTE format('REVOKE ALL ON %s FROM PUBLIC, app, plataforma, sistema, resolvedor_acesso, login_lojista', particao);
  END LOOP;
END;
$$;
