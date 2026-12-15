-- Substitua <nome> pelo nome da tabela.
CREATE TABLE <nome> (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants(id),
  -- colunas do domínio
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX <nome>_tenant_idx ON <nome> (tenant_id, created_at DESC);

ALTER TABLE <nome> ENABLE ROW LEVEL SECURITY;
ALTER TABLE <nome> FORCE ROW LEVEL SECURITY;

-- NULLIF evita erro de cast quando o parâmetro foi limpo ao fim da transação.
CREATE POLICY tenant_isolation ON <nome>
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER <nome>_updated_at
  BEFORE UPDATE ON <nome>
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
