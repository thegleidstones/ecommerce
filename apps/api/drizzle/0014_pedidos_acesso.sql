-- Pedidos (etapa 4b, fatia 2; decisão 0006): RLS, grants e triggers.
-- Regras (skill nova-tabela-multitenant): RLS ativo e forçado, políticas sempre com TO <papel>,
-- nada concedido por padrão. A matriz de acesso está em apps/api/test/isolamento/banco.e2e.spec.ts.
--   * pedidos, reservas_estoque e pagamentos: UPDATE só nas colunas de status; nada é apagado.
--   * pedido_itens e webhooks_recebidos: imutáveis (só SELECT e INSERT).
--   * pedidos_numeracao: contador por loja (SELECT, INSERT e UPDATE).
--   * plataforma: nenhum acesso até existir rota do Master (com auditoria_plataforma).
--   * sistema: nenhum acesso; os consumidores do worker usam o papel app com a loja do job.

DO $$
DECLARE
  tabela text;
BEGIN
  FOREACH tabela IN ARRAY ARRAY[
    'pedidos_numeracao', 'pedidos', 'pedido_itens', 'reservas_estoque', 'pagamentos',
    'webhooks_recebidos'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tabela);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tabela);
  END LOOP;

  FOREACH tabela IN ARRAY ARRAY['pedidos_numeracao', 'pedidos', 'reservas_estoque', 'pagamentos']
  LOOP
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO app
         USING      (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)
         WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      tabela
    );
  END LOOP;

  FOREACH tabela IN ARRAY ARRAY['pedido_itens', 'webhooks_recebidos'] LOOP
    EXECUTE format(
      'CREATE POLICY tenant_isolation_leitura ON %I FOR SELECT TO app
         USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      tabela
    );
    EXECUTE format(
      'CREATE POLICY tenant_isolation_gravacao ON %I FOR INSERT TO app
         WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      tabela
    );
  END LOOP;
END;
$$;
--> statement-breakpoint

GRANT SELECT, INSERT ON pedidos_numeracao, pedidos, reservas_estoque, pagamentos TO app;
--> statement-breakpoint
-- UPDATE só nas colunas que mudam (cliente, totais, número e chaves ficam como gravados). O trigger
-- de updated_at não precisa de privilégio na coluna.
GRANT UPDATE (ultimo_numero) ON pedidos_numeracao TO app;
--> statement-breakpoint
GRANT UPDATE (status, pago_em, encerrado_em) ON pedidos TO app;
--> statement-breakpoint
GRANT UPDATE (status, encerrada_em) ON reservas_estoque TO app;
--> statement-breakpoint
GRANT UPDATE (id_externo, status) ON pagamentos TO app;
--> statement-breakpoint
GRANT SELECT, INSERT ON pedido_itens, webhooks_recebidos TO app;
--> statement-breakpoint

CREATE TRIGGER pedidos_updated_at BEFORE UPDATE ON pedidos
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER reservas_estoque_updated_at BEFORE UPDATE ON reservas_estoque
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER pagamentos_updated_at BEFORE UPDATE ON pagamentos
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
