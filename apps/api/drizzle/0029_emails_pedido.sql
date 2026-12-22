CREATE TABLE "emails_pedido" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"pedido_id" uuid NOT NULL,
	"tipo" text NOT NULL,
	"estado" text DEFAULT 'pendente' NOT NULL,
	"provedor" text,
	"id_externo" text,
	"erro_codigo" text,
	"enviado_em" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "emails_pedido_tipo_key" UNIQUE("tenant_id","pedido_id","tipo"),
	CONSTRAINT "emails_pedido_tipo_valido" CHECK ("emails_pedido"."tipo" in ('pedido_recebido', 'pedido_pago')),
	CONSTRAINT "emails_pedido_estado_valido" CHECK ("emails_pedido"."estado" in ('pendente', 'enviado', 'ignorado', 'falhou')),
	CONSTRAINT "emails_pedido_enviado_coerente" CHECK (("emails_pedido"."estado" = 'enviado') = ("emails_pedido"."enviado_em" is not null)),
	CONSTRAINT "emails_pedido_erro_codigo" CHECK (("emails_pedido"."erro_codigo" is null or "emails_pedido"."erro_codigo" ~ '^[a-z0-9_]{1,64}$')
        and ("emails_pedido"."estado" not in ('ignorado', 'falhou') or "emails_pedido"."erro_codigo" is not null)),
	CONSTRAINT "emails_pedido_externo" CHECK ("emails_pedido"."id_externo" is null or "emails_pedido"."id_externo" ~ '^[A-Za-z0-9_-]{1,128}$')
);
--> statement-breakpoint
ALTER TABLE "emails_pedido" ADD CONSTRAINT "emails_pedido_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emails_pedido" ADD CONSTRAINT "emails_pedido_pedido_fk" FOREIGN KEY ("tenant_id","pedido_id") REFERENCES "public"."pedidos"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "emails_pedido_tipo_criado_idx" ON "emails_pedido" USING btree ("tenant_id","tipo","created_at");--> statement-breakpoint
-- E-mails do pedido ao comprador (etapa 6, fatia 1; decisão 0010). Acesso (skill
-- nova-tabela-multitenant; matriz em apps/api/test/isolamento/banco.e2e.spec.ts): só o app, com RLS
-- forçado, sem DELETE, UPDATE só nas colunas que mudam (nunca a loja, o pedido ou o tipo).
ALTER TABLE emails_pedido ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE emails_pedido FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON emails_pedido TO app
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
GRANT SELECT, INSERT ON emails_pedido TO app;
--> statement-breakpoint
GRANT UPDATE (estado, provedor, id_externo, erro_codigo, enviado_em) ON emails_pedido TO app;
--> statement-breakpoint
CREATE TRIGGER emails_pedido_updated_at BEFORE UPDATE ON emails_pedido
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
