ALTER TABLE "envio_etiquetas" DROP CONSTRAINT "envio_etiquetas_estado_valido";--> statement-breakpoint
ALTER TABLE "envios" ADD COLUMN "rastreado_em" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "envios_rastreio_idx" ON "envios" USING btree (coalesce("rastreado_em", "solicitado_em")) WHERE "envios"."estado" in ('comprado', 'gerado', 'postado', 'nao_entregue');--> statement-breakpoint
ALTER TABLE "envio_etiquetas" ADD CONSTRAINT "envio_etiquetas_estado_valido" CHECK ("envio_etiquetas"."estado" in ('pendente', 'no_carrinho', 'comprada', 'gerada', 'cancelada',
        'postada', 'entregue', 'nao_entregue'));--> statement-breakpoint
-- Rastreio (etapa 5, fatia 8e; decisão 0009). O app grava quando consultou; o varredor passa a ver
-- também os envios em trânsito, só pelos ids, o estado e as datas (nunca documento ou volumes).
GRANT UPDATE (rastreado_em) ON envios TO app;
--> statement-breakpoint
GRANT SELECT (rastreado_em) ON envios TO varredor_pedidos;
--> statement-breakpoint
ALTER POLICY envios_varredor ON envios
  USING (estado in ('solicitado', 'cancelamento_solicitado',
                    'comprado', 'gerado', 'postado', 'nao_entregue'));
--> statement-breakpoint
-- Envios em trânsito pedidos há menos de 60 dias e sem consulta há mais de 24 h. Rodízio entre lojas
-- como nas outras varreduras, os mais antigos primeiro (até 1000), com no máximo 100 por loja em cada
-- rodada: a cota do provedor é da conta da loja, e a cotação do checkout usa a mesma. Devolve só
-- (loja, id): o job relê sob RLS.
CREATE FUNCTION envios_a_rastrear(p_limite integer)
  RETURNS TABLE (tenant_id uuid, envio_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT v.tenant_id, v.id
    FROM (
      SELECT g.tenant_id, g.id, coalesce(g.rastreado_em, g.solicitado_em) AS marca,
             row_number() OVER (PARTITION BY g.tenant_id
                                ORDER BY coalesce(g.rastreado_em, g.solicitado_em)) AS ordem
        FROM public.envios g
       WHERE g.estado IN ('comprado', 'gerado', 'postado', 'nao_entregue')
         AND coalesce(g.rastreado_em, g.solicitado_em) <= now() - interval '24 hours'
         AND g.solicitado_em > now() - interval '60 days'
    ) v
   WHERE v.ordem <= 100
   ORDER BY v.ordem, v.marca
   LIMIT least(greatest(p_limite, 1), 1000);
$$;
--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO varredor_pedidos;
--> statement-breakpoint
ALTER FUNCTION envios_a_rastrear(integer) OWNER TO varredor_pedidos;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM varredor_pedidos;
--> statement-breakpoint
REVOKE ALL ON FUNCTION envios_a_rastrear(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION envios_a_rastrear(integer) TO app;
