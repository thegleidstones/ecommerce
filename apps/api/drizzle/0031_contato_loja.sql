CREATE TABLE "contato_loja" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"email" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contato_loja_email_valido" CHECK (char_length("contato_loja"."email") between 3 and 254 and "contato_loja"."email" !~ '[[:space:][:cntrl:]]'
        and position('@' in "contato_loja"."email") > 1)
);
--> statement-breakpoint
ALTER TABLE "contato_loja" ADD CONSTRAINT "contato_loja_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Contato público da loja (etapa 6, fatia 2b; decisão 0010). Acesso (skill nova-tabela-multitenant;
-- matriz em apps/api/test/isolamento/banco.e2e.spec.ts): só para o app, com RLS forçado, sem
-- DELETE, UPDATE só do e-mail (nunca a loja).
ALTER TABLE contato_loja ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE contato_loja FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON contato_loja TO app
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
GRANT SELECT, INSERT ON contato_loja TO app;
--> statement-breakpoint
GRANT UPDATE (email) ON contato_loja TO app;
--> statement-breakpoint
CREATE TRIGGER contato_loja_updated_at BEFORE UPDATE ON contato_loja
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
