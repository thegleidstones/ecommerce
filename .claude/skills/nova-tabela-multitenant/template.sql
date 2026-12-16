-- Substitua <nome> pelo nome da tabela. Veja docs/decisoes/0002-nucleo-multitenant.md.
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

-- Sempre com TO <papel>: política sem TO vale para todos e se soma (OU) às dos outros papéis.
-- NULLIF evita erro de cast quando o parâmetro foi limpo ao fim da transação.
CREATE POLICY tenant_isolation ON <nome> TO app, plataforma
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Nada é concedido por padrão: conceda só o que cada papel precisa (e registre na matriz do teste
-- apps/api/test/isolamento/banco.e2e.spec.ts).
GRANT SELECT, INSERT, UPDATE, DELETE ON <nome> TO app;

-- set_updated_at() já existe (migração 0001_nucleo_rls).
CREATE TRIGGER <nome>_updated_at
  BEFORE UPDATE ON <nome>
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Tabela particionada: grant só na tabela mãe, e em cada partição
--   ALTER TABLE <particao> ENABLE ROW LEVEL SECURITY; ALTER TABLE <particao> FORCE ROW LEVEL SECURITY;
--   REVOKE ALL ON <particao> FROM PUBLIC, app, plataforma, sistema, resolvedor_acesso;
-- (as políticas da mãe não valem para quem consulta a partição diretamente).
