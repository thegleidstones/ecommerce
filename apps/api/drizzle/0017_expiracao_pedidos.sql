ALTER TABLE "reservas_estoque" DROP CONSTRAINT "reservas_estoque_pedido_variacao_key";--> statement-breakpoint
CREATE INDEX "pedidos_aguardando_expira_idx" ON "pedidos" USING btree ("expira_em") WHERE "pedidos"."status" = 'aguardando_pagamento';--> statement-breakpoint
CREATE INDEX "pedidos_expirados_encerrado_idx" ON "pedidos" USING btree ("encerrado_em") WHERE "pedidos"."status" = 'expirado';--> statement-breakpoint
CREATE UNIQUE INDEX "reservas_estoque_pedido_variacao_key" ON "reservas_estoque" USING btree ("tenant_id","pedido_id","variacao_id") WHERE "reservas_estoque"."status" <> 'liberada';--> statement-breakpoint
-- Expiração dos pedidos e reconsulta das cobranças (etapa 4b, fatia 5; decisão 0006).
-- O worker varre todas as lojas antes de haver loja no contexto. O papel "app" não lê pedidos sem
-- loja definida; estas funções SECURITY DEFINER devolvem só (loja, id), e cada job relê tudo sob RLS
-- na loja dele. Dono: varredor_pedidos (sem login, criado em infra/postgres/init/01-papeis.sh), que
-- só lê as colunas usadas abaixo. Não é o "sistema": esse fica restrito ao publicador do outbox.
CREATE POLICY pedidos_varredor ON pedidos FOR SELECT TO varredor_pedidos
  USING (true);
--> statement-breakpoint
GRANT SELECT (id, tenant_id, status, expira_em, encerrado_em) ON pedidos TO varredor_pedidos;
--> statement-breakpoint
CREATE POLICY pagamentos_varredor ON pagamentos FOR SELECT TO varredor_pedidos
  USING (true);
--> statement-breakpoint
GRANT SELECT (id, tenant_id, pedido_id, status, id_externo) ON pagamentos TO varredor_pedidos;
--> statement-breakpoint
-- Pedidos aguardando pagamento com a reserva vencida (até 1000). Rodízio entre lojas: primeiro o
-- mais antigo de cada loja, depois o segundo de cada uma, e assim por diante. Uma loja com muitos
-- vencidos (ou com pedidos que falham sempre) não ocupa o lote inteiro.
CREATE FUNCTION pedidos_a_expirar(p_limite integer)
  RETURNS TABLE (tenant_id uuid, pedido_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT v.tenant_id, v.id
    FROM (
      SELECT p.tenant_id, p.id, p.expira_em,
             row_number() OVER (PARTITION BY p.tenant_id ORDER BY p.expira_em) AS ordem
        FROM public.pedidos p
       WHERE p.status = 'aguardando_pagamento'
         AND p.expira_em <= now()
    ) v
   ORDER BY v.ordem, v.expira_em
   LIMIT least(greatest(p_limite, 1), 1000);
$$;
--> statement-breakpoint
-- Cobranças ainda pendentes (com id externo) de pedidos expirados nas últimas 2 h: o webhook pode
-- ter se perdido. O Pix vence antes da reserva, então o que foi pago no prazo já aparece no provedor
-- e poucas consultas bastam (uma por janela de 30 min, até 4). Mesmo rodízio entre lojas, os
-- expirados mais recentes primeiro (até 1000).
CREATE FUNCTION cobrancas_a_reconsultar(p_limite integer)
  RETURNS TABLE (tenant_id uuid, pagamento_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT v.tenant_id, v.id
    FROM (
      SELECT g.tenant_id, g.id, p.encerrado_em,
             row_number() OVER (PARTITION BY g.tenant_id ORDER BY p.encerrado_em DESC) AS ordem
        FROM public.pedidos p
        JOIN public.pagamentos g ON g.tenant_id = p.tenant_id AND g.pedido_id = p.id
       WHERE p.status = 'expirado'
         AND p.encerrado_em > now() - interval '2 hours'
         AND g.status = 'pendente'
         AND g.id_externo IS NOT NULL
    ) v
   ORDER BY v.ordem, v.encerrado_em DESC
   LIMIT least(greatest(p_limite, 1), 1000);
$$;
--> statement-breakpoint
-- Trocar o dono exige que o novo dono tenha CREATE no schema: concedido só durante a troca.
GRANT CREATE ON SCHEMA public TO varredor_pedidos;
--> statement-breakpoint
ALTER FUNCTION pedidos_a_expirar(integer) OWNER TO varredor_pedidos;
--> statement-breakpoint
ALTER FUNCTION cobrancas_a_reconsultar(integer) OWNER TO varredor_pedidos;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM varredor_pedidos;
--> statement-breakpoint
REVOKE ALL ON FUNCTION pedidos_a_expirar(integer) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION cobrancas_a_reconsultar(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION pedidos_a_expirar(integer) TO app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION cobrancas_a_reconsultar(integer) TO app;
