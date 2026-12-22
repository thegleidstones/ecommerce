CREATE TABLE "links_acesso_equipe" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"usuario_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expira_em" timestamp with time zone NOT NULL,
	"usado_em" timestamp with time zone,
	"revogado_em" timestamp with time zone,
	"criado_por" uuid,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "credenciais_equipe" ADD COLUMN "segundo_fator_bloqueado_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "links_acesso_equipe" ADD CONSTRAINT "links_acesso_equipe_usuario_id_usuarios_equipe_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."usuarios_equipe"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "links_acesso_equipe" ADD CONSTRAINT "links_acesso_equipe_criado_por_usuarios_equipe_id_fk" FOREIGN KEY ("criado_por") REFERENCES "public"."usuarios_equipe"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "links_acesso_equipe_token_hash_key" ON "links_acesso_equipe" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "links_acesso_equipe_aberto_key" ON "links_acesso_equipe" USING btree ("usuario_id") WHERE "links_acesso_equipe"."usado_em" is null and "links_acesso_equipe"."revogado_em" is null;--> statement-breakpoint
-- Links de acesso da equipe (etapa 7, fatia 3a; decisão 0011). Tabela global, sem loja, só do papel
-- "plataforma", que altera apenas o uso e a revogação.
ALTER TABLE links_acesso_equipe ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE links_acesso_equipe FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY links_acesso_equipe_leitura ON links_acesso_equipe FOR SELECT TO plataforma
  USING (true);
--> statement-breakpoint
CREATE POLICY links_acesso_equipe_criacao ON links_acesso_equipe FOR INSERT TO plataforma
  WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY links_acesso_equipe_consumo ON links_acesso_equipe FOR UPDATE TO plataforma
  USING (true) WITH CHECK (true);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE (usado_em, revogado_em) ON links_acesso_equipe TO plataforma;
