CREATE TABLE "integracoes_loja" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"categoria" text NOT NULL,
	"provedor" text NOT NULL,
	"ambiente" text NOT NULL,
	"credenciais_cifradas" text,
	"credencial_dica" text,
	"ativa" boolean DEFAULT false NOT NULL,
	"status_conexao" text DEFAULT 'nao_testada' NOT NULL,
	"erro_codigo" text,
	"testada_em" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "integracoes_loja_provedor_key" UNIQUE("tenant_id","categoria","provedor"),
	CONSTRAINT "integracoes_loja_categoria_valida" CHECK ("integracoes_loja"."categoria" in ('pagamento')),
	CONSTRAINT "integracoes_loja_provedor_valido" CHECK ("integracoes_loja"."provedor" in ('falso')),
	CONSTRAINT "integracoes_loja_ambiente_valido" CHECK ("integracoes_loja"."ambiente" in ('sandbox', 'producao')),
	CONSTRAINT "integracoes_loja_status_valido" CHECK ("integracoes_loja"."status_conexao" in ('nao_testada', 'ok', 'falhou')),
	CONSTRAINT "integracoes_loja_erro_coerente" CHECK (("integracoes_loja"."status_conexao" = 'falhou') = ("integracoes_loja"."erro_codigo" is not null)),
	CONSTRAINT "integracoes_loja_dica_curta" CHECK ("integracoes_loja"."credencial_dica" is null or length("integracoes_loja"."credencial_dica") <= 8)
);
--> statement-breakpoint
ALTER TABLE "integracoes_loja" ADD CONSTRAINT "integracoes_loja_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "integracoes_loja_ativa_key" ON "integracoes_loja" USING btree ("tenant_id","categoria") WHERE "integracoes_loja"."ativa";--> statement-breakpoint
-- Integrações por loja (etapa 5, fatia 1; decisão 0008). Acesso (skill nova-tabela-multitenant): a
-- matriz está em apps/api/test/isolamento/banco.e2e.spec.ts. Só o app, com RLS forçado; nada é
-- apagado (desativar é UPDATE); UPDATE só nas colunas que mudam (nunca loja, categoria nem provedor).
-- Sem plataforma nem sistema: as credenciais cifradas não saem do contexto da loja.
ALTER TABLE integracoes_loja ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE integracoes_loja FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON integracoes_loja TO app
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
GRANT SELECT, INSERT ON integracoes_loja TO app;
--> statement-breakpoint
GRANT UPDATE (ambiente, credenciais_cifradas, credencial_dica, ativa, status_conexao, erro_codigo, testada_em) ON integracoes_loja TO app;
--> statement-breakpoint
CREATE TRIGGER integracoes_loja_updated_at BEFORE UPDATE ON integracoes_loja
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
