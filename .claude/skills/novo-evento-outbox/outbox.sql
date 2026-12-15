CREATE TABLE outbox_eventos (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants(id),
  tipo               text NOT NULL,
  agregado_id        uuid NOT NULL,
  dados              jsonb NOT NULL,
  chave_idempotencia text NOT NULL UNIQUE,
  criado_em          timestamptz NOT NULL DEFAULT now(),
  publicado_em       timestamptz
);

-- Índice parcial só dos pendentes.
CREATE INDEX outbox_pendentes_idx ON outbox_eventos (criado_em)
  WHERE publicado_em IS NULL;

ALTER TABLE outbox_eventos ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbox_eventos FORCE ROW LEVEL SECURITY;

-- A API só enxerga e grava eventos da loja da transação.
CREATE POLICY tenant_isolation ON outbox_eventos
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- O publicador enxerga todas as lojas. Troque <papel_publicador> pelo papel de
-- sistema (nunca o da API), que só lê e marca como publicado.
CREATE POLICY publicador_leitura ON outbox_eventos
  FOR SELECT TO <papel_publicador> USING (true);
CREATE POLICY publicador_marcacao ON outbox_eventos
  FOR UPDATE TO <papel_publicador> USING (true) WITH CHECK (true);
GRANT SELECT, UPDATE (publicado_em) ON outbox_eventos TO <papel_publicador>;

-- Publicador (papel de sistema, dentro de uma transação):
SELECT id, tenant_id, tipo, agregado_id, dados
FROM outbox_eventos
WHERE publicado_em IS NULL
ORDER BY criado_em
LIMIT 100
FOR UPDATE SKIP LOCKED;

-- Depois de enfileirar com sucesso:
-- UPDATE outbox_eventos SET publicado_em = now() WHERE id = ANY($1);
