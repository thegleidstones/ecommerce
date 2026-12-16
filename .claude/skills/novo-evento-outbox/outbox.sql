CREATE TABLE outbox_eventos (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants(id),
  tipo               text NOT NULL,
  agregado_id        uuid NOT NULL,
  dados              jsonb NOT NULL,
  chave_idempotencia text NOT NULL,
  criado_em          timestamptz NOT NULL DEFAULT now(),
  publicado_em       timestamptz
);

-- Única por loja (uma unicidade global serviria de oráculo entre lojas).
CREATE UNIQUE INDEX outbox_eventos_tenant_chave_key ON outbox_eventos (tenant_id, chave_idempotencia);

-- Índice parcial só dos pendentes.
CREATE INDEX outbox_pendentes_idx ON outbox_eventos (criado_em)
  WHERE publicado_em IS NULL;

ALTER TABLE outbox_eventos ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbox_eventos FORCE ROW LEVEL SECURITY;

-- Já criada na migração 0001_nucleo_rls (este arquivo é a referência do padrão).
-- A API só enxerga e grava eventos da loja da transação. Políticas sempre com TO <papel>.
CREATE POLICY tenant_isolation_leitura ON outbox_eventos FOR SELECT TO app, plataforma
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_isolation_gravacao ON outbox_eventos FOR INSERT TO app, plataforma
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT ON outbox_eventos TO app, plataforma;

-- O publicador (papel "sistema", nunca o da API) enxerga todas as lojas e só marca como publicado.
CREATE POLICY publicador_leitura ON outbox_eventos
  FOR SELECT TO sistema USING (true);
CREATE POLICY publicador_marcacao ON outbox_eventos
  FOR UPDATE TO sistema USING (true) WITH CHECK (true);
GRANT SELECT, UPDATE (publicado_em) ON outbox_eventos TO sistema;

-- Publicador (papel de sistema, dentro de uma transação):
SELECT id, tenant_id, tipo, agregado_id, dados
FROM outbox_eventos
WHERE publicado_em IS NULL
ORDER BY criado_em
LIMIT 100
FOR UPDATE SKIP LOCKED;

-- Depois de enfileirar com sucesso:
-- UPDATE outbox_eventos SET publicado_em = now() WHERE id = ANY($1);
