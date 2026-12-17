ALTER TABLE "pedidos" ADD COLUMN "carrinho_resumo" text NOT NULL;--> statement-breakpoint
CREATE INDEX "pedidos_tenant_carrinho_idx" ON "pedidos" USING btree ("tenant_id","carrinho_resumo");--> statement-breakpoint
ALTER TABLE "pedidos" ADD CONSTRAINT "pedidos_carrinho_resumo" CHECK ("pedidos"."carrinho_resumo" ~ '^[0-9a-f]{64}$');