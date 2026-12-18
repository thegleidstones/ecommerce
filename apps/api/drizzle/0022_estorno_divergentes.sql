ALTER TABLE "cobrancas_falsas" DROP CONSTRAINT "cobrancas_falsas_status_valido";--> statement-breakpoint
ALTER TABLE "cobrancas_falsas" DROP CONSTRAINT "cobrancas_falsas_pago";--> statement-breakpoint
ALTER TABLE "pagamentos" ADD COLUMN "divergencia" text;--> statement-breakpoint
ALTER TABLE "pagamentos" ADD COLUMN "divergente_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pagamentos" ADD COLUMN "estorno_estado" text;--> statement-breakpoint
ALTER TABLE "pagamentos" ADD COLUMN "estorno_solicitado_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pagamentos" ADD COLUMN "estorno_erro_codigo" text;--> statement-breakpoint
CREATE INDEX "pagamentos_a_devolver_idx" ON "pagamentos" USING btree ("tenant_id","pedido_id") WHERE "pagamentos"."divergencia" is not null and "pagamentos"."estorno_estado" is distinct from 'concluido';--> statement-breakpoint
CREATE INDEX "pagamentos_estorno_solicitado_idx" ON "pagamentos" USING btree ("estorno_solicitado_em") WHERE "pagamentos"."estorno_estado" = 'solicitado';--> statement-breakpoint
ALTER TABLE "pagamentos" ADD CONSTRAINT "pagamentos_divergencia_valida" CHECK ("pagamentos"."divergencia" is null or "pagamentos"."divergencia" in ('valor', 'pedido_encerrado', 'sem_saldo'));--> statement-breakpoint
ALTER TABLE "pagamentos" ADD CONSTRAINT "pagamentos_estorno_estado_valido" CHECK ("pagamentos"."estorno_estado" is null or "pagamentos"."estorno_estado" in ('solicitado', 'concluido', 'falhou'));--> statement-breakpoint
ALTER TABLE "pagamentos" ADD CONSTRAINT "pagamentos_estorno_erro_codigo" CHECK ("pagamentos"."estorno_erro_codigo" is null or "pagamentos"."estorno_erro_codigo" ~ '^[a-z0-9_]{1,64}$');--> statement-breakpoint
ALTER TABLE "pagamentos" ADD CONSTRAINT "pagamentos_divergencia_coerente" CHECK (("pagamentos"."divergencia" is null) = ("pagamentos"."divergente_em" is null)
        and ("pagamentos"."divergencia" is null or "pagamentos"."status" in ('aprovado', 'estornado')));--> statement-breakpoint
ALTER TABLE "pagamentos" ADD CONSTRAINT "pagamentos_estorno_coerente" CHECK (("pagamentos"."estorno_estado" is null or "pagamentos"."divergencia" is not null)
        and ("pagamentos"."estorno_estado" is null) = ("pagamentos"."estorno_solicitado_em" is null)
        and ("pagamentos"."estorno_estado" is not distinct from 'falhou') = ("pagamentos"."estorno_erro_codigo" is not null)
        and ("pagamentos"."status" <> 'estornado' or "pagamentos"."estorno_estado" = 'concluido'));--> statement-breakpoint
ALTER TABLE "cobrancas_falsas" ADD CONSTRAINT "cobrancas_falsas_status_valido" CHECK ("cobrancas_falsas"."status" in ('pendente', 'pago', 'cancelado', 'estornado'));--> statement-breakpoint
ALTER TABLE "cobrancas_falsas" ADD CONSTRAINT "cobrancas_falsas_pago" CHECK (("cobrancas_falsas"."status" in ('pago', 'estornado')) = ("cobrancas_falsas"."pago_em" is not null));--> statement-breakpoint
-- Estorno de pagamentos divergentes (etapa 5, fatia 5a; decisão 0008). Acesso (skill
-- nova-tabela-multitenant; matriz em apps/api/test/isolamento/banco.e2e.spec.ts): o app grava a
-- divergência na confirmação e o estado do estorno (rota do dono e consumidor do worker). RLS das
-- tabelas não muda. Divergências anteriores a esta migração não são preenchidas (sem produção ainda).
GRANT UPDATE (divergencia, divergente_em, estorno_estado, estorno_solicitado_em, estorno_erro_codigo) ON pagamentos TO app;
--> statement-breakpoint
-- Rede de segurança do estorno (webhook perdido): o varredor lê só o estado e a data do pedido de
-- estorno, além do que já lia.
GRANT SELECT (estorno_estado, estorno_solicitado_em) ON pagamentos TO varredor_pedidos;
--> statement-breakpoint
-- Estornos solicitados há mais de 15 min e há menos de 7 dias, ainda sem confirmação do provedor.
-- Depois de 7 dias, ficam para a conciliação (fatia 6). Rodízio entre lojas como nas outras
-- varreduras, os mais antigos primeiro (até 1000). Devolve só (loja, id): o job relê sob RLS.
CREATE FUNCTION estornos_a_reconsultar(p_limite integer)
  RETURNS TABLE (tenant_id uuid, pagamento_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT v.tenant_id, v.id
    FROM (
      SELECT g.tenant_id, g.id, g.estorno_solicitado_em,
             row_number() OVER (PARTITION BY g.tenant_id ORDER BY g.estorno_solicitado_em) AS ordem
        FROM public.pagamentos g
       WHERE g.estorno_estado = 'solicitado'
         AND g.estorno_solicitado_em <= now() - interval '15 minutes'
         AND g.estorno_solicitado_em > now() - interval '7 days'
    ) v
   ORDER BY v.ordem, v.estorno_solicitado_em
   LIMIT least(greatest(p_limite, 1), 1000);
$$;
--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO varredor_pedidos;
--> statement-breakpoint
ALTER FUNCTION estornos_a_reconsultar(integer) OWNER TO varredor_pedidos;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM varredor_pedidos;
--> statement-breakpoint
REVOKE ALL ON FUNCTION estornos_a_reconsultar(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION estornos_a_reconsultar(integer) TO app;
