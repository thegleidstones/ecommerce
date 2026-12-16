CREATE TABLE "auditoria_loja" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"ator_tipo" text NOT NULL,
	"ator_id" uuid,
	"acao" text NOT NULL,
	"alvo" text,
	"dados" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"request_id" text,
	"ip" "inet",
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auditoria_loja_pkey" PRIMARY KEY("id","criado_em"),
	CONSTRAINT "auditoria_loja_ator_valido" CHECK ("auditoria_loja"."ator_tipo" in ('lojista', 'equipe', 'sistema'))
) PARTITION BY RANGE ("criado_em");
--> statement-breakpoint
CREATE TABLE "auditoria_plataforma" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ator_tipo" text NOT NULL,
	"ator_id" uuid,
	"acao" text NOT NULL,
	"alvo" text,
	"dados" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"request_id" text,
	"ip" "inet",
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "auditoria_plataforma_ator_valido" CHECK ("auditoria_plataforma"."ator_tipo" in ('equipe', 'lojista', 'sistema'))
);
--> statement-breakpoint
CREATE TABLE "membros_loja" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"usuario_id" uuid NOT NULL,
	"papel" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "membros_loja_papel_valido" CHECK ("membros_loja"."papel" in ('dono', 'gerente', 'operador', 'somente_leitura'))
);
--> statement-breakpoint
CREATE TABLE "outbox_eventos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"tipo" text NOT NULL,
	"agregado_id" uuid NOT NULL,
	"dados" jsonb NOT NULL,
	"chave_idempotencia" text NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"publicado_em" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "tenants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"nome" text NOT NULL,
	"subdominio" text NOT NULL,
	"documento" text NOT NULL,
	"status" text DEFAULT 'pendente' NOT NULL,
	"banco" text DEFAULT 'principal' NOT NULL,
	"ativada_em" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenants_subdominio_formato" CHECK ("tenants"."subdominio" ~ '^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$'),
	CONSTRAINT "tenants_documento_formato" CHECK ("tenants"."documento" ~ '^([0-9]{11}|[0-9]{14})$'),
	CONSTRAINT "tenants_status_valido" CHECK ("tenants"."status" in ('pendente', 'ativa', 'suspensa')),
	CONSTRAINT "tenants_nome_tamanho" CHECK (char_length("tenants"."nome") between 2 and 120)
);
--> statement-breakpoint
CREATE TABLE "usuarios_equipe" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"nome" text NOT NULL,
	"email" text NOT NULL,
	"papel" text NOT NULL,
	"ativo" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "usuarios_equipe_email_minusculo" CHECK ("usuarios_equipe"."email" = lower("usuarios_equipe"."email")),
	CONSTRAINT "usuarios_equipe_papel_valido" CHECK ("usuarios_equipe"."papel" in ('administrador', 'suporte', 'financeiro', 'somente_leitura'))
);
--> statement-breakpoint
CREATE TABLE "usuarios_lojista" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"nome" text NOT NULL,
	"email" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "usuarios_lojista_email_minusculo" CHECK ("usuarios_lojista"."email" = lower("usuarios_lojista"."email"))
);
--> statement-breakpoint
ALTER TABLE "auditoria_loja" ADD CONSTRAINT "auditoria_loja_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membros_loja" ADD CONSTRAINT "membros_loja_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membros_loja" ADD CONSTRAINT "membros_loja_usuario_id_usuarios_lojista_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."usuarios_lojista"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbox_eventos" ADD CONSTRAINT "outbox_eventos_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "auditoria_loja_tenant_idx" ON "auditoria_loja" USING btree ("tenant_id","criado_em" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "auditoria_plataforma_criado_idx" ON "auditoria_plataforma" USING btree ("criado_em" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "membros_loja_tenant_usuario_key" ON "membros_loja" USING btree ("tenant_id","usuario_id");--> statement-breakpoint
CREATE INDEX "membros_loja_usuario_idx" ON "membros_loja" USING btree ("usuario_id");--> statement-breakpoint
CREATE UNIQUE INDEX "outbox_eventos_tenant_chave_key" ON "outbox_eventos" USING btree ("tenant_id","chave_idempotencia");--> statement-breakpoint
CREATE INDEX "outbox_pendentes_idx" ON "outbox_eventos" USING btree ("criado_em") WHERE "outbox_eventos"."publicado_em" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "tenants_subdominio_key" ON "tenants" USING btree ("subdominio");--> statement-breakpoint
CREATE UNIQUE INDEX "usuarios_equipe_email_key" ON "usuarios_equipe" USING btree ("email");--> statement-breakpoint
CREATE UNIQUE INDEX "usuarios_lojista_email_key" ON "usuarios_lojista" USING btree ("email");