CREATE TABLE "pagamentos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"pedido_id" uuid NOT NULL,
	"provedor" text NOT NULL,
	"chave_idempotencia" uuid NOT NULL,
	"id_externo" text,
	"metodo" text NOT NULL,
	"valor_centavos" integer NOT NULL,
	"status" text DEFAULT 'pendente' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pagamentos_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "pagamentos_tenant_chave_key" UNIQUE("tenant_id","chave_idempotencia"),
	CONSTRAINT "pagamentos_tenant_externo_key" UNIQUE("tenant_id","provedor","id_externo"),
	CONSTRAINT "pagamentos_metodo_valido" CHECK ("pagamentos"."metodo" in ('pix', 'cartao')),
	CONSTRAINT "pagamentos_valor" CHECK ("pagamentos"."valor_centavos" > 0),
	CONSTRAINT "pagamentos_status_valido" CHECK ("pagamentos"."status" in ('pendente', 'aprovado', 'recusado', 'cancelado', 'estornado'))
);
--> statement-breakpoint
CREATE TABLE "pedido_itens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"pedido_id" uuid NOT NULL,
	"variacao_id" uuid NOT NULL,
	"produto_nome" text NOT NULL,
	"variacao_descricao" text NOT NULL,
	"sku" text,
	"preco_unitario_centavos" integer NOT NULL,
	"quantidade" integer NOT NULL,
	"total_centavos" integer NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pedido_itens_pedido_variacao_key" UNIQUE("tenant_id","pedido_id","variacao_id"),
	CONSTRAINT "pedido_itens_quantidade" CHECK ("pedido_itens"."quantidade" >= 1),
	CONSTRAINT "pedido_itens_total" CHECK ("pedido_itens"."preco_unitario_centavos" >= 0
        and "pedido_itens"."total_centavos" = "pedido_itens"."preco_unitario_centavos" * "pedido_itens"."quantidade")
);
--> statement-breakpoint
CREATE TABLE "pedidos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"numero" integer NOT NULL,
	"status" text DEFAULT 'aguardando_pagamento' NOT NULL,
	"metodo_pagamento" text NOT NULL,
	"subtotal_centavos" integer NOT NULL,
	"frete_centavos" integer NOT NULL,
	"total_centavos" integer NOT NULL,
	"cliente_email" text NOT NULL,
	"cliente_nome" text NOT NULL,
	"cliente_cpf" text NOT NULL,
	"cliente_telefone" text NOT NULL,
	"endereco_entrega" jsonb NOT NULL,
	"chave_idempotencia" uuid NOT NULL,
	"hash_corpo" text NOT NULL,
	"expira_em" timestamp with time zone NOT NULL,
	"pago_em" timestamp with time zone,
	"encerrado_em" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pedidos_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "pedidos_tenant_numero_key" UNIQUE("tenant_id","numero"),
	CONSTRAINT "pedidos_tenant_chave_key" UNIQUE("tenant_id","chave_idempotencia"),
	CONSTRAINT "pedidos_numero_positivo" CHECK ("pedidos"."numero" >= 1),
	CONSTRAINT "pedidos_status_valido" CHECK ("pedidos"."status" in ('aguardando_pagamento', 'pago', 'expirado', 'cancelado')),
	CONSTRAINT "pedidos_metodo_valido" CHECK ("pedidos"."metodo_pagamento" in ('pix', 'cartao')),
	CONSTRAINT "pedidos_totais" CHECK ("pedidos"."subtotal_centavos" >= 0 and "pedidos"."frete_centavos" >= 0
        and "pedidos"."total_centavos" = "pedidos"."subtotal_centavos" + "pedidos"."frete_centavos"),
	CONSTRAINT "pedidos_cpf" CHECK ("pedidos"."cliente_cpf" ~ '^[0-9]{11}$'),
	CONSTRAINT "pedidos_hash" CHECK ("pedidos"."hash_corpo" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "pedidos_datas_coerentes" CHECK (("pedidos"."status" = 'pago') = ("pedidos"."pago_em" is not null)
        and ("pedidos"."status" in ('expirado', 'cancelado')) = ("pedidos"."encerrado_em" is not null))
);
--> statement-breakpoint
CREATE TABLE "pedidos_numeracao" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"ultimo_numero" integer NOT NULL,
	CONSTRAINT "pedidos_numeracao_positivo" CHECK ("pedidos_numeracao"."ultimo_numero" >= 1)
);
--> statement-breakpoint
CREATE TABLE "reservas_estoque" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"pedido_id" uuid NOT NULL,
	"variacao_id" uuid NOT NULL,
	"quantidade" integer NOT NULL,
	"status" text DEFAULT 'ativa' NOT NULL,
	"expira_em" timestamp with time zone NOT NULL,
	"encerrada_em" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reservas_estoque_pedido_variacao_key" UNIQUE("tenant_id","pedido_id","variacao_id"),
	CONSTRAINT "reservas_estoque_quantidade" CHECK ("reservas_estoque"."quantidade" >= 1),
	CONSTRAINT "reservas_estoque_status_valido" CHECK ("reservas_estoque"."status" in ('ativa', 'baixada', 'liberada')),
	CONSTRAINT "reservas_estoque_encerrada" CHECK (("reservas_estoque"."status" = 'ativa') = ("reservas_estoque"."encerrada_em" is null))
);
--> statement-breakpoint
CREATE TABLE "webhooks_recebidos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"provedor" text NOT NULL,
	"evento_externo_id" text NOT NULL,
	"corpo" jsonb NOT NULL,
	"recebido_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "webhooks_recebidos_evento_key" UNIQUE("tenant_id","provedor","evento_externo_id")
);
--> statement-breakpoint
ALTER TABLE "pagamentos" ADD CONSTRAINT "pagamentos_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pagamentos" ADD CONSTRAINT "pagamentos_pedido_fk" FOREIGN KEY ("tenant_id","pedido_id") REFERENCES "public"."pedidos"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pedido_itens" ADD CONSTRAINT "pedido_itens_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pedido_itens" ADD CONSTRAINT "pedido_itens_pedido_fk" FOREIGN KEY ("tenant_id","pedido_id") REFERENCES "public"."pedidos"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pedido_itens" ADD CONSTRAINT "pedido_itens_variacao_fk" FOREIGN KEY ("tenant_id","variacao_id") REFERENCES "public"."variacoes"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pedidos" ADD CONSTRAINT "pedidos_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pedidos_numeracao" ADD CONSTRAINT "pedidos_numeracao_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservas_estoque" ADD CONSTRAINT "reservas_estoque_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservas_estoque" ADD CONSTRAINT "reservas_estoque_pedido_fk" FOREIGN KEY ("tenant_id","pedido_id") REFERENCES "public"."pedidos"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservas_estoque" ADD CONSTRAINT "reservas_estoque_variacao_fk" FOREIGN KEY ("tenant_id","variacao_id") REFERENCES "public"."variacoes"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhooks_recebidos" ADD CONSTRAINT "webhooks_recebidos_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pagamentos_pedido_idx" ON "pagamentos" USING btree ("tenant_id","pedido_id");--> statement-breakpoint
CREATE INDEX "pedidos_tenant_criado_idx" ON "pedidos" USING btree ("tenant_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "reservas_estoque_ativas_expira_idx" ON "reservas_estoque" USING btree ("tenant_id","expira_em") WHERE "reservas_estoque"."status" = 'ativa';--> statement-breakpoint
CREATE INDEX "webhooks_recebidos_recebido_idx" ON "webhooks_recebidos" USING btree ("tenant_id","recebido_em");