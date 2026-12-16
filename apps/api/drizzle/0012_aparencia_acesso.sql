-- Aparência, tema fase 1 (plano da etapa 4, fatia 3): RLS, grants e triggers.
-- Regras (skill nova-tabela-multitenant): RLS ativo e forçado, políticas sempre com TO <papel>,
-- nada concedido por padrão. A matriz de acesso está em apps/api/test/isolamento/banco.e2e.spec.ts.
--   * temas_loja: uma linha por loja; app lê, cria e altera (sem DELETE).
--   * temas_loja_versoes: histórico imutável (só SELECT e INSERT). Baixo volume: sem partição.
--   * imagens_loja: exclusão lógica (sem DELETE), como imagens_produto.
--   * plataforma: nenhum acesso até existir rota do Master (com auditoria_plataforma).

ALTER TABLE temas_loja ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE temas_loja FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE temas_loja_versoes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE temas_loja_versoes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE imagens_loja ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE imagens_loja FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

CREATE POLICY tenant_isolation ON temas_loja TO app
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY tenant_isolation ON imagens_loja TO app
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY tenant_isolation_leitura ON temas_loja_versoes FOR SELECT TO app
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY tenant_isolation_gravacao ON temas_loja_versoes FOR INSERT TO app
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE ON temas_loja, imagens_loja TO app;
--> statement-breakpoint
GRANT SELECT, INSERT ON temas_loja_versoes TO app;
--> statement-breakpoint

CREATE TRIGGER temas_loja_updated_at BEFORE UPDATE ON temas_loja
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER imagens_loja_updated_at BEFORE UPDATE ON imagens_loja
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
