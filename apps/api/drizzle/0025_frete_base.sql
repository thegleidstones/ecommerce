CREATE TABLE "frete_loja" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"remetente_nome" text NOT NULL,
	"remetente_documento" text NOT NULL,
	"remetente_telefone" text NOT NULL,
	"remetente_email" text NOT NULL,
	"inscricao_estadual" text,
	"endereco" jsonb NOT NULL,
	"contingencia_centavos" integer,
	"contingencia_prazo_dias" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "frete_loja_contingencia_completa" CHECK (("frete_loja"."contingencia_centavos" is null) = ("frete_loja"."contingencia_prazo_dias" is null)),
	CONSTRAINT "frete_loja_contingencia_valida" CHECK ("frete_loja"."contingencia_centavos" >= 0 and "frete_loja"."contingencia_prazo_dias" >= 0)
);
--> statement-breakpoint
ALTER TABLE "integracoes_loja" DROP CONSTRAINT "integracoes_loja_categoria_valida";--> statement-breakpoint
ALTER TABLE "integracoes_loja" DROP CONSTRAINT "integracoes_loja_provedor_valido";--> statement-breakpoint
ALTER TABLE "integracoes_loja" ADD COLUMN "credencial_expira_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "frete_loja" ADD CONSTRAINT "frete_loja_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "integracoes_loja_renovacao_idx" ON "integracoes_loja" USING btree ("credencial_expira_em") WHERE "integracoes_loja"."credencial_expira_em" is not null;--> statement-breakpoint
ALTER TABLE "integracoes_loja" ADD CONSTRAINT "integracoes_loja_expiracao_coerente" CHECK ("integracoes_loja"."credencial_expira_em" is null or "integracoes_loja"."credenciais_cifradas" is not null);--> statement-breakpoint
ALTER TABLE "integracoes_loja" ADD CONSTRAINT "integracoes_loja_categoria_valida" CHECK ("integracoes_loja"."categoria" in ('pagamento', 'frete'));--> statement-breakpoint
ALTER TABLE "integracoes_loja" ADD CONSTRAINT "integracoes_loja_provedor_valido" CHECK (("integracoes_loja"."categoria" = 'pagamento' and "integracoes_loja"."provedor" in ('falso', 'asaas'))
        or ("integracoes_loja"."categoria" = 'frete' and "integracoes_loja"."provedor" in ('falso', 'melhor_envio')));--> statement-breakpoint
-- Base do frete (etapa 5, fatia 8a; decisão 0009). Acesso (skill nova-tabela-multitenant; matriz em
-- apps/api/test/isolamento/banco.e2e.spec.ts): frete_loja só para o app, com RLS forçado, sem
-- DELETE, UPDATE só nas colunas que mudam (nunca a loja).
ALTER TABLE frete_loja ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE frete_loja FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON frete_loja TO app
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
GRANT SELECT, INSERT ON frete_loja TO app;
--> statement-breakpoint
GRANT UPDATE (remetente_nome, remetente_documento, remetente_telefone, remetente_email, inscricao_estadual, endereco, contingencia_centavos, contingencia_prazo_dias) ON frete_loja TO app;
--> statement-breakpoint
CREATE TRIGGER frete_loja_updated_at BEFORE UPDATE ON frete_loja
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
GRANT UPDATE (credencial_expira_em) ON integracoes_loja TO app;
--> statement-breakpoint
-- A varredura da renovação só enxerga integrações com vencimento, e nelas só ids, prazo e o código
-- da última falha: nunca as credenciais, nem cifradas.
CREATE POLICY integracoes_varredor ON integracoes_loja FOR SELECT TO varredor_pedidos
  USING (credencial_expira_em IS NOT NULL);
--> statement-breakpoint
GRANT SELECT (id, tenant_id, credencial_expira_em, erro_codigo) ON integracoes_loja TO varredor_pedidos;
--> statement-breakpoint
-- Integrações com o token vencendo em menos de 10 dias, das que vencem antes para as que vencem
-- depois (até 1000). As que o provedor já recusou (`reautorizar`) esperam o lojista autorizar de
-- novo. Devolve só (loja, id): o job relê tudo sob RLS.
CREATE FUNCTION integracoes_a_renovar(p_limite integer)
  RETURNS TABLE (tenant_id uuid, integracao_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT i.tenant_id, i.id
    FROM public.integracoes_loja i
   WHERE i.credencial_expira_em < now() + interval '10 days'
     AND i.erro_codigo IS DISTINCT FROM 'reautorizar'
   ORDER BY i.credencial_expira_em, i.id
   LIMIT least(greatest(p_limite, 1), 1000);
$$;
--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO varredor_pedidos;
--> statement-breakpoint
ALTER FUNCTION integracoes_a_renovar(integer) OWNER TO varredor_pedidos;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM varredor_pedidos;
--> statement-breakpoint
REVOKE ALL ON FUNCTION integracoes_a_renovar(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION integracoes_a_renovar(integer) TO app;
