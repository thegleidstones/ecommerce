ALTER TABLE "pedidos" ADD COLUMN "frete" jsonb;--> statement-breakpoint
ALTER TABLE "frete_loja" ADD COLUMN "postagem_dias" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "frete_loja" ADD CONSTRAINT "frete_loja_postagem_dias" CHECK ("frete_loja"."postagem_dias" between 0 and 30);--> statement-breakpoint
-- Cotação do frete (etapa 5, fatia 8c; decisão 0009). pedidos.frete entra pelo INSERT da tabela
-- inteira (0014) e não muda depois: sem UPDATE. postagem_dias muda pelo painel: UPDATE na coluna
-- nova, como as outras de frete_loja (0025).
GRANT UPDATE (postagem_dias) ON frete_loja TO app;
