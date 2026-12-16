CREATE TABLE "imagens_loja" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"status" text DEFAULT 'enviando' NOT NULL,
	"tipo_original" text NOT NULL,
	"tamanho_bytes" integer NOT NULL,
	"versao" integer DEFAULT 1 NOT NULL,
	"larguras" integer[] DEFAULT '{}'::integer[] NOT NULL,
	"excluido_em" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "imagens_loja_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "imagens_loja_status_valido" CHECK ("imagens_loja"."status" in ('enviando', 'processando', 'pronta', 'falhou')),
	CONSTRAINT "imagens_loja_tipo_valido" CHECK ("imagens_loja"."tipo_original" in ('image/jpeg', 'image/png', 'image/webp')),
	CONSTRAINT "imagens_loja_tamanho_valido" CHECK ("imagens_loja"."tamanho_bytes" > 0),
	CONSTRAINT "imagens_loja_versao_valida" CHECK ("imagens_loja"."versao" >= 1)
);
--> statement-breakpoint
CREATE TABLE "temas_loja" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"rascunho" jsonb NOT NULL,
	"revisao" integer DEFAULT 1 NOT NULL,
	"publicado" jsonb,
	"versao" integer DEFAULT 0 NOT NULL,
	"revisao_publicada" integer,
	"publicado_em" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "temas_loja_revisao_valida" CHECK ("temas_loja"."revisao" >= 1),
	CONSTRAINT "temas_loja_publicacao_coerente" CHECK (("temas_loja"."versao" = 0 and "temas_loja"."publicado" is null and "temas_loja"."publicado_em" is null and "temas_loja"."revisao_publicada" is null)
       or ("temas_loja"."versao" > 0 and "temas_loja"."publicado" is not null and "temas_loja"."publicado_em" is not null and "temas_loja"."revisao_publicada" is not null))
);
--> statement-breakpoint
CREATE TABLE "temas_loja_versoes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"versao" integer NOT NULL,
	"tema" jsonb NOT NULL,
	"publicado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "temas_loja_versoes_tenant_versao_key" UNIQUE("tenant_id","versao"),
	CONSTRAINT "temas_loja_versoes_versao_valida" CHECK ("temas_loja_versoes"."versao" >= 1)
);
--> statement-breakpoint
ALTER TABLE "imagens_loja" ADD CONSTRAINT "imagens_loja_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "temas_loja" ADD CONSTRAINT "temas_loja_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "temas_loja_versoes" ADD CONSTRAINT "temas_loja_versoes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "temas_loja_versoes" ADD CONSTRAINT "temas_loja_versoes_tema_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."temas_loja"("tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "imagens_loja_tenant_criado_idx" ON "imagens_loja" USING btree ("tenant_id","created_at" DESC NULLS LAST);