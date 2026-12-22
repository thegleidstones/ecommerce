ALTER TABLE "emails_pedido" DROP CONSTRAINT "emails_pedido_tipo_valido";--> statement-breakpoint
ALTER TABLE "emails_pedido" ADD CONSTRAINT "emails_pedido_tipo_valido" CHECK ("emails_pedido"."tipo" in ('pedido_recebido', 'pedido_pago', 'pedido_expirado', 'pedido_enviado',
        'pedido_entregue', 'pedido_cancelado'));