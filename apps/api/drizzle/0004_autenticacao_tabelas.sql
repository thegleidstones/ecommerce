CREATE TABLE "codigos_recuperacao_equipe" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"usuario_id" uuid NOT NULL,
	"hash" text NOT NULL,
	"usado_em" timestamp with time zone,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "convites_lojista" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"usuario_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expira_em" timestamp with time zone NOT NULL,
	"usado_em" timestamp with time zone,
	"revogado_em" timestamp with time zone,
	"criado_por" uuid,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "credenciais_equipe" (
	"usuario_id" uuid PRIMARY KEY NOT NULL,
	"hash_senha" text NOT NULL,
	"totp_cifrado" text,
	"totp_ativado_em" timestamp with time zone,
	"totp_ultimo_passo" bigint,
	"cadastro_2fa_liberado" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "credenciais_lojista" (
	"usuario_id" uuid PRIMARY KEY NOT NULL,
	"hash_senha" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "codigos_recuperacao_equipe" ADD CONSTRAINT "codigos_recuperacao_equipe_usuario_id_usuarios_equipe_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."usuarios_equipe"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "convites_lojista" ADD CONSTRAINT "convites_lojista_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "convites_lojista" ADD CONSTRAINT "convites_lojista_usuario_id_usuarios_lojista_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."usuarios_lojista"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "convites_lojista" ADD CONSTRAINT "convites_lojista_criado_por_usuarios_equipe_id_fk" FOREIGN KEY ("criado_por") REFERENCES "public"."usuarios_equipe"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credenciais_equipe" ADD CONSTRAINT "credenciais_equipe_usuario_id_usuarios_equipe_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."usuarios_equipe"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credenciais_lojista" ADD CONSTRAINT "credenciais_lojista_usuario_id_usuarios_lojista_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."usuarios_lojista"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "codigos_recuperacao_equipe_usuario_hash_key" ON "codigos_recuperacao_equipe" USING btree ("usuario_id","hash");--> statement-breakpoint
CREATE UNIQUE INDEX "convites_lojista_token_hash_key" ON "convites_lojista" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "convites_lojista_aberto_key" ON "convites_lojista" USING btree ("tenant_id","usuario_id") WHERE "convites_lojista"."usado_em" is null and "convites_lojista"."revogado_em" is null;--> statement-breakpoint
CREATE INDEX "convites_lojista_tenant_idx" ON "convites_lojista" USING btree ("tenant_id");