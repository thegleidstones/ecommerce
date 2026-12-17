-- Lista de pedidos do painel filtrada por status (etapa 4c, fatia 1; decisão 0007).
-- CREATE INDEX comum: a tabela ainda é pequena. Com volume, trocar por CONCURRENTLY fora da transação.
CREATE INDEX "pedidos_tenant_status_criado_idx" ON "pedidos" USING btree ("tenant_id","status","created_at" DESC NULLS LAST);
