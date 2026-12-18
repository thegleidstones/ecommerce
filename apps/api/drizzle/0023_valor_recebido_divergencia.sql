ALTER TABLE "pagamentos" ADD COLUMN "valor_recebido_centavos" integer;--> statement-breakpoint
-- Valor recebido do pagamento divergente (etapa 5, fatia 5b; decisão 0008). Divergências gravadas
-- antes desta migração (só bancos locais e de teste: ainda não há produção) recebem o valor cobrado.
-- É exato em 'pedido_encerrado' e 'sem_saldo' (o comprador pagou o cobrado) e aproximado em 'valor',
-- cujo valor pago só ficou no evento pagamento.divergente do outbox. O migrador não tem BYPASSRLS e
-- o RLS de pagamentos é forçado: sem desligar o FORCE por um instante (na mesma transação), o UPDATE
-- não veria nenhuma linha e o CHECK abaixo falharia.
ALTER TABLE "pagamentos" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "pagamentos" SET "valor_recebido_centavos" = "valor_centavos" WHERE "divergencia" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "pagamentos" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "pagamentos" ADD CONSTRAINT "pagamentos_valor_recebido_coerente" CHECK (("pagamentos"."divergencia" is null) = ("pagamentos"."valor_recebido_centavos" is null)
        and ("pagamentos"."valor_recebido_centavos" is null or "pagamentos"."valor_recebido_centavos" >= 0));--> statement-breakpoint
-- Acesso (matriz em apps/api/test/isolamento/banco.e2e.spec.ts): o app grava o valor recebido junto
-- com a divergência, na confirmação do pagamento. RLS não muda.
GRANT UPDATE (valor_recebido_centavos) ON pagamentos TO app;
