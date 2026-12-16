-- Núcleo multi-tenant: RLS, políticas, grants, partições, triggers e funções de acesso.
-- Regras (skill nova-tabela-multitenant e docs/decisoes/0002-nucleo-multitenant.md):
--   * toda tabela do public tem RLS ativo e FORÇADO, com políticas "TO <papel>" explícitas;
--   * nenhum privilégio é concedido por padrão: cada papel recebe só o que está aqui;
--   * a loja da transação vem de set_config('app.tenant_id', ..., true) (equivale a SET LOCAL).

-- ---------------------------------------------------------------- funções auxiliares
CREATE FUNCTION set_updated_at() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION set_updated_at() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER tenants_updated_at BEFORE UPDATE ON tenants
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER usuarios_equipe_updated_at BEFORE UPDATE ON usuarios_equipe
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER usuarios_lojista_updated_at BEFORE UPDATE ON usuarios_lojista
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER membros_loja_updated_at BEFORE UPDATE ON membros_loja
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint

-- ---------------------------------------------------------------- RLS em todas as tabelas
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
ALTER TABLE usuarios_equipe ENABLE ROW LEVEL SECURITY;
ALTER TABLE usuarios_equipe FORCE ROW LEVEL SECURITY;
ALTER TABLE usuarios_lojista ENABLE ROW LEVEL SECURITY;
ALTER TABLE usuarios_lojista FORCE ROW LEVEL SECURITY;
ALTER TABLE membros_loja ENABLE ROW LEVEL SECURITY;
ALTER TABLE membros_loja FORCE ROW LEVEL SECURITY;
ALTER TABLE auditoria_loja ENABLE ROW LEVEL SECURITY;
ALTER TABLE auditoria_loja FORCE ROW LEVEL SECURITY;
ALTER TABLE auditoria_plataforma ENABLE ROW LEVEL SECURITY;
ALTER TABLE auditoria_plataforma FORCE ROW LEVEL SECURITY;
ALTER TABLE outbox_eventos ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbox_eventos FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- ---------------------------------------------------------------- tenants (a própria loja)
-- app: só a linha da loja da transação, só leitura.
CREATE POLICY tenants_loja_atual ON tenants FOR SELECT TO app
  USING (id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
-- plataforma (Master): cadastra, lista e ativa todas. É o único USING (true) em tabela de lojas.
CREATE POLICY tenants_plataforma ON tenants TO plataforma
  USING (true) WITH CHECK (true);
GRANT SELECT ON tenants TO app;
GRANT SELECT, INSERT, UPDATE ON tenants TO plataforma;
--> statement-breakpoint

-- ---------------------------------------------------------------- usuarios_equipe (só Master)
CREATE POLICY usuarios_equipe_plataforma ON usuarios_equipe TO plataforma
  USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE ON usuarios_equipe TO plataforma;
--> statement-breakpoint

-- ---------------------------------------------------------------- usuarios_lojista (identidade global)
-- app: nenhum acesso direto (evita listar e-mails de todas as lojas ou trocar o e-mail de outro dono).
CREATE POLICY usuarios_lojista_plataforma ON usuarios_lojista TO plataforma
  USING (true) WITH CHECK (true);
CREATE POLICY usuarios_lojista_resolvedor ON usuarios_lojista FOR SELECT TO resolvedor_acesso
  USING (true);
GRANT SELECT, INSERT, UPDATE ON usuarios_lojista TO plataforma;
GRANT SELECT (id, nome, email) ON usuarios_lojista TO resolvedor_acesso;
--> statement-breakpoint

-- ---------------------------------------------------------------- membros_loja (dado de loja)
CREATE POLICY tenant_isolation ON membros_loja TO app, plataforma
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY membros_loja_resolvedor ON membros_loja FOR SELECT TO resolvedor_acesso
  USING (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON membros_loja TO app, plataforma;
GRANT SELECT (tenant_id, usuario_id, papel) ON membros_loja TO resolvedor_acesso;
--> statement-breakpoint

-- ---------------------------------------------------------------- auditoria_loja (só INSERT e SELECT)
CREATE POLICY tenant_isolation_leitura ON auditoria_loja FOR SELECT TO app, plataforma
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_isolation_gravacao ON auditoria_loja FOR INSERT TO app, plataforma
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT ON auditoria_loja TO app, plataforma;
--> statement-breakpoint

-- Partições mensais: a partição padrão e 24 meses a partir do mês da migração.
-- As políticas da tabela mãe não valem para quem consulta uma partição diretamente: por isso cada
-- partição tem RLS forçado e nenhum privilégio para os papéis da aplicação (acesso só pela mãe).
CREATE TABLE auditoria_loja_padrao PARTITION OF auditoria_loja DEFAULT;
--> statement-breakpoint
DO $$
DECLARE
  inicio date := date_trunc('month', now())::date;
  mes date;
  nome text;
BEGIN
  FOR i IN 0..23 LOOP
    mes := (inicio + make_interval(months => i))::date;
    nome := format('auditoria_loja_%s', to_char(mes, 'YYYY_MM'));
    EXECUTE format(
      'CREATE TABLE %I PARTITION OF auditoria_loja FOR VALUES FROM (%L) TO (%L)',
      nome, mes, (mes + interval '1 month')::date
    );
  END LOOP;
END;
$$;
--> statement-breakpoint
DO $$
DECLARE
  particao regclass;
BEGIN
  FOR particao IN
    SELECT inhrelid::regclass FROM pg_inherits WHERE inhparent = 'auditoria_loja'::regclass
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', particao);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', particao);
    EXECUTE format('REVOKE ALL ON %s FROM PUBLIC, app, plataforma, sistema, resolvedor_acesso', particao);
  END LOOP;
END;
$$;
--> statement-breakpoint

-- ---------------------------------------------------------------- auditoria_plataforma (só Master)
CREATE POLICY auditoria_plataforma_leitura ON auditoria_plataforma FOR SELECT TO plataforma
  USING (true);
CREATE POLICY auditoria_plataforma_gravacao ON auditoria_plataforma FOR INSERT TO plataforma
  WITH CHECK (true);
GRANT SELECT, INSERT ON auditoria_plataforma TO plataforma;
--> statement-breakpoint

-- ---------------------------------------------------------------- outbox_eventos
-- app e plataforma gravam (e leem) só eventos da loja da transação.
CREATE POLICY tenant_isolation_leitura ON outbox_eventos FOR SELECT TO app, plataforma
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY tenant_isolation_gravacao ON outbox_eventos FOR INSERT TO app, plataforma
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT ON outbox_eventos TO app, plataforma;
-- sistema (publicador): lê todas as lojas e só marca publicado_em.
CREATE POLICY publicador_leitura ON outbox_eventos FOR SELECT TO sistema USING (true);
CREATE POLICY publicador_marcacao ON outbox_eventos FOR UPDATE TO sistema
  USING (true) WITH CHECK (true);
GRANT SELECT, UPDATE (publicado_em) ON outbox_eventos TO sistema;
--> statement-breakpoint

-- ---------------------------------------------------------------- funções de acesso (SECURITY DEFINER)
-- Resolvem o login e as lojas de um usuário antes de haver loja no contexto, sem dar ao app
-- acesso às tabelas. search_path fixo evita sequestro por objetos de outro schema.
CREATE FUNCTION lojista_por_email(p_email text)
  RETURNS TABLE (id uuid, nome text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
  SELECT u.id, u.nome FROM public.usuarios_lojista u WHERE u.email = lower(p_email);
$$;
--> statement-breakpoint
CREATE FUNCTION lojas_do_usuario(p_usuario_id uuid)
  RETURNS TABLE (tenant_id uuid, papel text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
  SELECT m.tenant_id, m.papel FROM public.membros_loja m WHERE m.usuario_id = p_usuario_id;
$$;
--> statement-breakpoint
-- Trocar o dono exige que o novo dono tenha CREATE no schema: concedido só durante a troca.
GRANT CREATE ON SCHEMA public TO resolvedor_acesso;
ALTER FUNCTION lojista_por_email(text) OWNER TO resolvedor_acesso;
ALTER FUNCTION lojas_do_usuario(uuid) OWNER TO resolvedor_acesso;
REVOKE CREATE ON SCHEMA public FROM resolvedor_acesso;
REVOKE ALL ON FUNCTION lojista_por_email(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION lojas_do_usuario(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lojista_por_email(text) TO app;
GRANT EXECUTE ON FUNCTION lojas_do_usuario(uuid) TO app;
