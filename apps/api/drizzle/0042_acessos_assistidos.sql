CREATE TABLE "acessos_assistidos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"usuario_id" uuid NOT NULL,
	"motivo" text NOT NULL,
	"chamado" text,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"expira_em" timestamp with time zone NOT NULL,
	"encerrado_em" timestamp with time zone,
	CONSTRAINT "acessos_assistidos_motivo_valido" CHECK ("acessos_assistidos"."motivo" in ('chamado', 'configuracao', 'investigacao', 'pedido_lojista', 'outro'))
);
--> statement-breakpoint
ALTER TABLE "acessos_assistidos" ADD CONSTRAINT "acessos_assistidos_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "acessos_assistidos" ADD CONSTRAINT "acessos_assistidos_usuario_id_usuarios_equipe_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."usuarios_equipe"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "acessos_assistidos_aberto_key" ON "acessos_assistidos" USING btree ("tenant_id","usuario_id") WHERE "acessos_assistidos"."encerrado_em" is null;--> statement-breakpoint
-- Acesso assistido (etapa 7, fatia 5a; decisão 0011). Só o papel "plataforma", com a loja definida na
-- transação, e só o fim muda. Nada para o "app": o painel do lojista não chega a esta tabela.
ALTER TABLE acessos_assistidos ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE acessos_assistidos FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON acessos_assistidos TO plataforma
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE (encerrado_em) ON acessos_assistidos TO plataforma;
