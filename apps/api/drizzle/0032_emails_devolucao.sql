ALTER TABLE "emails_pedido" ADD COLUMN "entrega" text;--> statement-breakpoint
ALTER TABLE "emails_pedido" ADD COLUMN "entrega_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "emails_pedido" ADD CONSTRAINT "emails_pedido_entrega_valida" CHECK ("emails_pedido"."entrega" in ('devolvido', 'reclamado', 'bloqueado'));--> statement-breakpoint
ALTER TABLE "emails_pedido" ADD CONSTRAINT "emails_pedido_entrega_coerente" CHECK (("emails_pedido"."entrega" is null) = ("emails_pedido"."entrega_em" is null));--> statement-breakpoint
-- Aviso do provedor de e-mail (etapa 6, fatia 2c; decisão 0010): só o app grava, pelo webhook.
GRANT UPDATE (entrega, entrega_em) ON emails_pedido TO app;
