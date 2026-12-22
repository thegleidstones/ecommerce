ALTER TABLE "pagamentos" DROP CONSTRAINT "pagamentos_divergencia_valida";--> statement-breakpoint
ALTER TABLE "pedidos" DROP CONSTRAINT "pedidos_datas_coerentes";--> statement-breakpoint
ALTER TABLE "pagamentos" ADD CONSTRAINT "pagamentos_divergencia_valida" CHECK ("pagamentos"."divergencia" is null or "pagamentos"."divergencia" in ('valor', 'pedido_encerrado', 'sem_saldo', 'pedido_cancelado'));--> statement-breakpoint
ALTER TABLE "pedidos" ADD CONSTRAINT "pedidos_datas_coerentes" CHECK (("pedidos"."status" <> 'pago' or "pedidos"."pago_em" is not null)
        and ("pedidos"."pago_em" is null or "pedidos"."status" in ('pago', 'cancelado'))
        and ("pedidos"."status" in ('expirado', 'cancelado')) = ("pedidos"."encerrado_em" is not null));