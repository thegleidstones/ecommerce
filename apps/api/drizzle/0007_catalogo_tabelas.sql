CREATE TABLE "categorias" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"nome" text NOT NULL,
	"slug" text NOT NULL,
	"categoria_pai_id" uuid,
	"ordem" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "categorias_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "categorias_pai_diferente" CHECK ("categorias"."categoria_pai_id" is null or "categorias"."categoria_pai_id" <> "categorias"."id")
);
--> statement-breakpoint
CREATE TABLE "estoque_movimentacoes" (
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"variacao_id" uuid NOT NULL,
	"tipo" text NOT NULL,
	"quantidade" integer NOT NULL,
	"saldo_apos" integer NOT NULL,
	"origem" text NOT NULL,
	"motivo" text,
	"referencia_id" uuid,
	"ator_tipo" text NOT NULL,
	"ator_id" uuid,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "estoque_movimentacoes_pkey" PRIMARY KEY("id","criado_em"),
	CONSTRAINT "estoque_movimentacoes_tipo_valido" CHECK ("estoque_movimentacoes"."tipo" in ('entrada', 'saida', 'ajuste', 'reserva', 'liberacao', 'baixa')),
	CONSTRAINT "estoque_movimentacoes_origem_valida" CHECK ("estoque_movimentacoes"."origem" in ('painel', 'cadastro', 'pedido', 'sistema')),
	CONSTRAINT "estoque_movimentacoes_ator_valido" CHECK ("estoque_movimentacoes"."ator_tipo" in ('lojista', 'equipe', 'sistema')),
	CONSTRAINT "estoque_movimentacoes_quantidade" CHECK ("estoque_movimentacoes"."quantidade" <> 0),
	CONSTRAINT "estoque_movimentacoes_saldo" CHECK ("estoque_movimentacoes"."saldo_apos" >= 0)
) PARTITION BY RANGE ("criado_em");
--> statement-breakpoint
CREATE TABLE "estoque_saldos" (
	"tenant_id" uuid NOT NULL,
	"variacao_id" uuid NOT NULL,
	"disponivel" integer DEFAULT 0 NOT NULL,
	"reservado" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "estoque_saldos_pkey" PRIMARY KEY("tenant_id","variacao_id"),
	CONSTRAINT "estoque_saldos_nao_negativo" CHECK ("estoque_saldos"."disponivel" >= 0 and "estoque_saldos"."reservado" >= 0)
);
--> statement-breakpoint
CREATE TABLE "imagens_produto" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"produto_id" uuid NOT NULL,
	"opcao_valor_id" uuid,
	"status" text DEFAULT 'enviando' NOT NULL,
	"tipo_original" text NOT NULL,
	"tamanho_bytes" integer NOT NULL,
	"versao" integer DEFAULT 1 NOT NULL,
	"larguras" integer[] DEFAULT '{}'::integer[] NOT NULL,
	"ordem" integer DEFAULT 0 NOT NULL,
	"texto_alternativo" text,
	"excluido_em" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "imagens_produto_status_valido" CHECK ("imagens_produto"."status" in ('enviando', 'processando', 'pronta', 'falhou')),
	CONSTRAINT "imagens_produto_tipo_valido" CHECK ("imagens_produto"."tipo_original" in ('image/jpeg', 'image/png', 'image/webp')),
	CONSTRAINT "imagens_produto_tamanho_valido" CHECK ("imagens_produto"."tamanho_bytes" > 0)
);
--> statement-breakpoint
CREATE TABLE "opcao_valores" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"opcao_id" uuid NOT NULL,
	"valor" text NOT NULL,
	"ordem" integer DEFAULT 0 NOT NULL,
	"cor_hex" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "opcao_valores_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "opcao_valores_tenant_opcao_id_key" UNIQUE("tenant_id","opcao_id","id"),
	CONSTRAINT "opcao_valores_cor_formato" CHECK ("opcao_valores"."cor_hex" ~ '^#[0-9a-fA-F]{6}$')
);
--> statement-breakpoint
CREATE TABLE "opcoes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"nome" text NOT NULL,
	"ordem" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "opcoes_tenant_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "produto_categorias" (
	"tenant_id" uuid NOT NULL,
	"produto_id" uuid NOT NULL,
	"categoria_id" uuid NOT NULL,
	CONSTRAINT "produto_categorias_pkey" PRIMARY KEY("tenant_id","produto_id","categoria_id")
);
--> statement-breakpoint
CREATE TABLE "produtos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"nome" text NOT NULL,
	"slug" text NOT NULL,
	"descricao" text,
	"marca" text,
	"status" text DEFAULT 'rascunho' NOT NULL,
	"ncm" text,
	"cest" text,
	"origem" text,
	"unidade" text DEFAULT 'UN' NOT NULL,
	"cfop_padrao" text,
	"cst_csosn" text,
	"atributos" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"busca_texto" text GENERATED ALWAYS AS (lower(f_unaccent("produtos"."nome" || ' ' || coalesce("produtos"."marca", '') || ' ' || left(coalesce("produtos"."descricao", ''), 500)))) STORED,
	"excluido_em" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "produtos_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "produtos_status_valido" CHECK ("produtos"."status" in ('rascunho', 'ativo', 'arquivado')),
	CONSTRAINT "produtos_ncm_formato" CHECK ("produtos"."ncm" ~ '^[0-9]{8}$'),
	CONSTRAINT "produtos_cest_formato" CHECK ("produtos"."cest" ~ '^[0-9]{7}$'),
	CONSTRAINT "produtos_origem_valida" CHECK ("produtos"."origem" ~ '^[0-8]$'),
	CONSTRAINT "produtos_unidade_valida" CHECK ("produtos"."unidade" in ('UN', 'PC', 'PAR', 'KIT', 'CJ')),
	CONSTRAINT "produtos_cfop_formato" CHECK ("produtos"."cfop_padrao" ~ '^[1-7][0-9]{3}$'),
	CONSTRAINT "produtos_cst_formato" CHECK ("produtos"."cst_csosn" ~ '^[0-9]{2,3}$')
);
--> statement-breakpoint
CREATE TABLE "slug_redirecionamentos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"slug_antigo" text NOT NULL,
	"produto_id" uuid NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "variacao_valores" (
	"tenant_id" uuid NOT NULL,
	"variacao_id" uuid NOT NULL,
	"opcao_id" uuid NOT NULL,
	"opcao_valor_id" uuid NOT NULL,
	CONSTRAINT "variacao_valores_pkey" PRIMARY KEY("tenant_id","variacao_id","opcao_id")
);
--> statement-breakpoint
CREATE TABLE "variacoes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"produto_id" uuid NOT NULL,
	"sku" text NOT NULL,
	"preco_centavos" integer DEFAULT 0 NOT NULL,
	"preco_promocional_centavos" integer,
	"custo_centavos" integer,
	"gtin" text,
	"peso_g" integer,
	"altura_mm" integer,
	"largura_mm" integer,
	"comprimento_mm" integer,
	"ativa" boolean DEFAULT true NOT NULL,
	"assinatura" text NOT NULL,
	"ordem" integer DEFAULT 0 NOT NULL,
	"excluido_em" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "variacoes_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "variacoes_preco_valido" CHECK ("variacoes"."preco_centavos" >= 0),
	CONSTRAINT "variacoes_promocional_valido" CHECK ("variacoes"."preco_promocional_centavos" is null or ("variacoes"."preco_promocional_centavos" >= 0 and "variacoes"."preco_promocional_centavos" < "variacoes"."preco_centavos")),
	CONSTRAINT "variacoes_custo_valido" CHECK ("variacoes"."custo_centavos" is null or "variacoes"."custo_centavos" >= 0),
	CONSTRAINT "variacoes_medidas_validas" CHECK (coalesce("variacoes"."peso_g", 1) > 0 and coalesce("variacoes"."altura_mm", 1) > 0 and coalesce("variacoes"."largura_mm", 1) > 0 and coalesce("variacoes"."comprimento_mm", 1) > 0)
);
--> statement-breakpoint
ALTER TABLE "categorias" ADD CONSTRAINT "categorias_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "categorias" ADD CONSTRAINT "categorias_pai_fk" FOREIGN KEY ("tenant_id","categoria_pai_id") REFERENCES "public"."categorias"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estoque_movimentacoes" ADD CONSTRAINT "estoque_movimentacoes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estoque_movimentacoes" ADD CONSTRAINT "estoque_movimentacoes_variacao_fk" FOREIGN KEY ("tenant_id","variacao_id") REFERENCES "public"."variacoes"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estoque_saldos" ADD CONSTRAINT "estoque_saldos_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estoque_saldos" ADD CONSTRAINT "estoque_saldos_variacao_fk" FOREIGN KEY ("tenant_id","variacao_id") REFERENCES "public"."variacoes"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imagens_produto" ADD CONSTRAINT "imagens_produto_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imagens_produto" ADD CONSTRAINT "imagens_produto_produto_fk" FOREIGN KEY ("tenant_id","produto_id") REFERENCES "public"."produtos"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imagens_produto" ADD CONSTRAINT "imagens_produto_valor_fk" FOREIGN KEY ("tenant_id","opcao_valor_id") REFERENCES "public"."opcao_valores"("tenant_id","id") ON DELETE SET NULL ("opcao_valor_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opcao_valores" ADD CONSTRAINT "opcao_valores_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opcao_valores" ADD CONSTRAINT "opcao_valores_opcao_fk" FOREIGN KEY ("tenant_id","opcao_id") REFERENCES "public"."opcoes"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opcoes" ADD CONSTRAINT "opcoes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "produto_categorias" ADD CONSTRAINT "produto_categorias_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "produto_categorias" ADD CONSTRAINT "produto_categorias_produto_fk" FOREIGN KEY ("tenant_id","produto_id") REFERENCES "public"."produtos"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "produto_categorias" ADD CONSTRAINT "produto_categorias_categoria_fk" FOREIGN KEY ("tenant_id","categoria_id") REFERENCES "public"."categorias"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "produtos" ADD CONSTRAINT "produtos_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slug_redirecionamentos" ADD CONSTRAINT "slug_redirecionamentos_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slug_redirecionamentos" ADD CONSTRAINT "slug_redirecionamentos_produto_fk" FOREIGN KEY ("tenant_id","produto_id") REFERENCES "public"."produtos"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variacao_valores" ADD CONSTRAINT "variacao_valores_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variacao_valores" ADD CONSTRAINT "variacao_valores_variacao_fk" FOREIGN KEY ("tenant_id","variacao_id") REFERENCES "public"."variacoes"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variacao_valores" ADD CONSTRAINT "variacao_valores_valor_fk" FOREIGN KEY ("tenant_id","opcao_id","opcao_valor_id") REFERENCES "public"."opcao_valores"("tenant_id","opcao_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variacoes" ADD CONSTRAINT "variacoes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variacoes" ADD CONSTRAINT "variacoes_produto_fk" FOREIGN KEY ("tenant_id","produto_id") REFERENCES "public"."produtos"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "categorias_tenant_slug_key" ON "categorias" USING btree ("tenant_id","slug");--> statement-breakpoint
CREATE INDEX "estoque_movimentacoes_variacao_idx" ON "estoque_movimentacoes" USING btree ("tenant_id","variacao_id","criado_em" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "imagens_produto_tenant_produto_idx" ON "imagens_produto" USING btree ("tenant_id","produto_id","ordem");--> statement-breakpoint
CREATE UNIQUE INDEX "opcao_valores_opcao_valor_key" ON "opcao_valores" USING btree ("tenant_id","opcao_id",lower("valor"));--> statement-breakpoint
CREATE UNIQUE INDEX "opcoes_tenant_nome_key" ON "opcoes" USING btree ("tenant_id",lower("nome"));--> statement-breakpoint
CREATE INDEX "produto_categorias_categoria_idx" ON "produto_categorias" USING btree ("tenant_id","categoria_id");--> statement-breakpoint
CREATE UNIQUE INDEX "produtos_tenant_slug_key" ON "produtos" USING btree ("tenant_id","slug");--> statement-breakpoint
CREATE INDEX "produtos_tenant_atualizado_idx" ON "produtos" USING btree ("tenant_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "produtos_tenant_status_idx" ON "produtos" USING btree ("tenant_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "slug_redirecionamentos_tenant_slug_key" ON "slug_redirecionamentos" USING btree ("tenant_id","slug_antigo");--> statement-breakpoint
CREATE INDEX "variacao_valores_valor_idx" ON "variacao_valores" USING btree ("tenant_id","opcao_valor_id");--> statement-breakpoint
CREATE UNIQUE INDEX "variacoes_tenant_sku_key" ON "variacoes" USING btree ("tenant_id","sku") WHERE "variacoes"."excluido_em" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "variacoes_produto_assinatura_key" ON "variacoes" USING btree ("tenant_id","produto_id","assinatura") WHERE "variacoes"."excluido_em" is null;--> statement-breakpoint
CREATE INDEX "variacoes_tenant_produto_idx" ON "variacoes" USING btree ("tenant_id","produto_id");
