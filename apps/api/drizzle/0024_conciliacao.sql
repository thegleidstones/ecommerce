ALTER TABLE "pagamentos" DROP CONSTRAINT "pagamentos_estorno_coerente";--> statement-breakpoint
ALTER TABLE "pagamentos" ADD COLUMN "estornado_fora_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pagamentos" ADD COLUMN "contestacao" text;--> statement-breakpoint
ALTER TABLE "pagamentos" ADD COLUMN "contestacao_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pagamentos" ADD COLUMN "contestacao_encerrada_em" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "pagamentos_conciliacao_aviso_idx" ON "pagamentos" USING btree ("tenant_id","pedido_id") WHERE "pagamentos"."contestacao" = 'aberta' or "pagamentos"."estornado_fora_em" is not null;--> statement-breakpoint
CREATE INDEX "pagamentos_provedor_criado_idx" ON "pagamentos" USING btree ("provedor","created_at");--> statement-breakpoint
ALTER TABLE "pagamentos" ADD CONSTRAINT "pagamentos_estornado_fora_coerente" CHECK ("pagamentos"."estornado_fora_em" is null or ("pagamentos"."status" = 'estornado' and "pagamentos"."estorno_estado" is null));--> statement-breakpoint
ALTER TABLE "pagamentos" ADD CONSTRAINT "pagamentos_contestacao_valida" CHECK ("pagamentos"."contestacao" is null or "pagamentos"."contestacao" in ('aberta', 'ganha', 'perdida'));--> statement-breakpoint
ALTER TABLE "pagamentos" ADD CONSTRAINT "pagamentos_contestacao_coerente" CHECK (("pagamentos"."contestacao" is null) = ("pagamentos"."contestacao_em" is null)
        and ("pagamentos"."contestacao" is not null and "pagamentos"."contestacao" <> 'aberta') = ("pagamentos"."contestacao_encerrada_em" is not null)
        and ("pagamentos"."contestacao" is distinct from 'aberta' or "pagamentos"."status" = 'aprovado')
        and ("pagamentos"."contestacao" is distinct from 'ganha' or "pagamentos"."status" in ('aprovado', 'estornado'))
        and ("pagamentos"."contestacao" is distinct from 'perdida' or "pagamentos"."status" = 'estornado'));--> statement-breakpoint
ALTER TABLE "pagamentos" ADD CONSTRAINT "pagamentos_estorno_coerente" CHECK (("pagamentos"."estorno_estado" is null or "pagamentos"."divergencia" is not null)
        and ("pagamentos"."estorno_estado" is null) = ("pagamentos"."estorno_solicitado_em" is null)
        and ("pagamentos"."estorno_estado" is not distinct from 'falhou') = ("pagamentos"."estorno_erro_codigo" is not null)
        and ("pagamentos"."status" <> 'estornado' or "pagamentos"."estorno_estado" is not distinct from 'concluido'
          or "pagamentos"."estornado_fora_em" is not null or "pagamentos"."contestacao" is not distinct from 'perdida'));--> statement-breakpoint
-- Conciliação diária com o provedor (etapa 5, fatia 6a; decisão 0008). Acesso (skill
-- nova-tabela-multitenant; matriz em apps/api/test/isolamento/banco.e2e.spec.ts): o app grava o
-- estorno feito no provedor e a contestação (conciliação e webhook, no worker). RLS não muda.
GRANT UPDATE (estornado_fora_em, contestacao, contestacao_em, contestacao_encerrada_em) ON pagamentos TO app;
--> statement-breakpoint
-- A varredura da conciliação lê só o provedor e a data de criação, além do que já lia.
GRANT SELECT (provedor, created_at) ON pagamentos TO varredor_pedidos;
--> statement-breakpoint
-- Lojas com algum pagamento do provedor criado nos últimos p_dias (1 a 90): cada uma recebe um job
-- de conciliação, que relê a integração e os pagamentos sob RLS (sem integração com o provedor, o
-- job não faz nada). As de pagamento mais antigo primeiro (até 1000). Devolve só a loja.
CREATE FUNCTION lojas_a_conciliar(p_provedor text, p_dias integer, p_limite integer)
  RETURNS TABLE (tenant_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT g.tenant_id
    FROM public.pagamentos g
   WHERE g.provedor = p_provedor
     AND g.created_at > now() - make_interval(days => least(greatest(p_dias, 1), 90))
   GROUP BY g.tenant_id
   ORDER BY min(g.created_at), g.tenant_id
   LIMIT least(greatest(p_limite, 1), 1000);
$$;
--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO varredor_pedidos;
--> statement-breakpoint
ALTER FUNCTION lojas_a_conciliar(text, integer, integer) OWNER TO varredor_pedidos;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM varredor_pedidos;
--> statement-breakpoint
REVOKE ALL ON FUNCTION lojas_a_conciliar(text, integer, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION lojas_a_conciliar(text, integer, integer) TO app;
