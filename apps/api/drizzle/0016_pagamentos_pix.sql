CREATE TABLE "cobrancas_falsas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"id_externo" text NOT NULL,
	"chave_idempotencia" uuid NOT NULL,
	"valor_centavos" integer NOT NULL,
	"status" text DEFAULT 'pendente' NOT NULL,
	"pix_copia_cola" text NOT NULL,
	"pago_em" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cobrancas_falsas_tenant_chave_key" UNIQUE("tenant_id","chave_idempotencia"),
	CONSTRAINT "cobrancas_falsas_tenant_externo_key" UNIQUE("tenant_id","id_externo"),
	CONSTRAINT "cobrancas_falsas_valor" CHECK ("cobrancas_falsas"."valor_centavos" > 0),
	CONSTRAINT "cobrancas_falsas_status_valido" CHECK ("cobrancas_falsas"."status" in ('pendente', 'pago')),
	CONSTRAINT "cobrancas_falsas_pago" CHECK (("cobrancas_falsas"."status" = 'pago') = ("cobrancas_falsas"."pago_em" is not null))
);
--> statement-breakpoint
ALTER TABLE "pagamentos" ADD COLUMN "pix_copia_cola" text;--> statement-breakpoint
ALTER TABLE "pagamentos" ADD COLUMN "expira_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cobrancas_falsas" ADD CONSTRAINT "cobrancas_falsas_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pagamentos_pedido_vivo_key" ON "pagamentos" USING btree ("tenant_id","pedido_id") WHERE "pagamentos"."status" in ('pendente', 'aprovado');--> statement-breakpoint
-- Cobrança Pix (etapa 4b, fatia 4a; decisão 0006). Acesso (skill nova-tabela-multitenant): a
-- matriz está em apps/api/test/isolamento/banco.e2e.spec.ts.
--   * pagamentos: o UPDATE do app passa a cobrir o código Pix e o prazo, gravados quando o provedor
--     responde.
--   * cobrancas_falsas: estado do provedor falso. Só o app, com RLS forçado; UPDATE só em status e
--     pago_em; nada é apagado. Sem plataforma nem sistema.
GRANT UPDATE (pix_copia_cola, expira_em) ON pagamentos TO app;
--> statement-breakpoint
ALTER TABLE cobrancas_falsas ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE cobrancas_falsas FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON cobrancas_falsas TO app
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
GRANT SELECT, INSERT ON cobrancas_falsas TO app;
--> statement-breakpoint
GRANT UPDATE (status, pago_em) ON cobrancas_falsas TO app;
--> statement-breakpoint
CREATE TRIGGER cobrancas_falsas_updated_at BEFORE UPDATE ON cobrancas_falsas
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
