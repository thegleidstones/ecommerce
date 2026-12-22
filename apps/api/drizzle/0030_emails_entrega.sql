ALTER TABLE "emails_pedido" DROP CONSTRAINT "emails_pedido_tipo_valido";--> statement-breakpoint
ALTER TABLE "envios" ADD COLUMN "postado_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "envios" ADD COLUMN "entregue_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "emails_pedido" ADD CONSTRAINT "emails_pedido_tipo_valido" CHECK ("emails_pedido"."tipo" in ('pedido_recebido', 'pedido_pago', 'pedido_expirado', 'pedido_enviado',
        'pedido_entregue'));--> statement-breakpoint
-- Avisos de envio e entrega (etapa 6, fatia 2a; decisão 0010). O app grava quando soube da postagem e
-- da entrega; os envios anteriores ficam sem data (sem e-mail de fato antigo).
GRANT UPDATE (postado_em, entregue_em) ON envios TO app;
