-- Autenticação (decisão 0003): RLS, grants e funções de credencial.
--   * credenciais_lojista: nenhum papel da aplicação lê o hash. O login passa pelas funções abaixo,
--     executáveis só pelo papel "login_lojista" (pool próprio, só no módulo de login da API).
--   * convites_lojista: criados pelo "plataforma" na transação da loja; consumidos de forma atômica
--     por definir_senha_por_convite, que nunca sobrescreve uma senha existente.
--   * credenciais_equipe e codigos_recuperacao_equipe: só o "plataforma" (módulo Master).

ALTER TABLE credenciais_lojista ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE credenciais_lojista FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE convites_lojista ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE convites_lojista FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE credenciais_equipe ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE credenciais_equipe FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE codigos_recuperacao_equipe ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE codigos_recuperacao_equipe FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TRIGGER credenciais_lojista_updated_at BEFORE UPDATE ON credenciais_lojista
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER credenciais_equipe_updated_at BEFORE UPDATE ON credenciais_equipe
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint

-- ---------------------------------------------------------------- credenciais_lojista
-- plataforma: só sabe SE o usuário já tem senha (para decidir entre convite e vínculo).
CREATE POLICY credenciais_lojista_plataforma ON credenciais_lojista FOR SELECT TO plataforma
  USING (true);
--> statement-breakpoint
GRANT SELECT (usuario_id) ON credenciais_lojista TO plataforma;
--> statement-breakpoint
CREATE POLICY credenciais_lojista_resolvedor_leitura ON credenciais_lojista FOR SELECT
  TO resolvedor_acesso USING (true);
--> statement-breakpoint
CREATE POLICY credenciais_lojista_resolvedor_gravacao ON credenciais_lojista FOR INSERT
  TO resolvedor_acesso WITH CHECK (true);
--> statement-breakpoint
GRANT SELECT (usuario_id, hash_senha), INSERT (usuario_id, hash_senha) ON credenciais_lojista
  TO resolvedor_acesso;
--> statement-breakpoint

-- ---------------------------------------------------------------- convites_lojista (por loja)
CREATE POLICY tenant_isolation ON convites_lojista TO plataforma
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE (revogado_em) ON convites_lojista TO plataforma;
--> statement-breakpoint
CREATE POLICY convites_lojista_resolvedor_leitura ON convites_lojista FOR SELECT
  TO resolvedor_acesso USING (true);
--> statement-breakpoint
CREATE POLICY convites_lojista_resolvedor_consumo ON convites_lojista FOR UPDATE
  TO resolvedor_acesso USING (true) WITH CHECK (true);
--> statement-breakpoint
GRANT SELECT (id, tenant_id, usuario_id, token_hash, expira_em, usado_em, revogado_em),
  UPDATE (usado_em) ON convites_lojista TO resolvedor_acesso;
--> statement-breakpoint

-- ---------------------------------------------------------------- equipe (só Master)
CREATE POLICY credenciais_equipe_plataforma ON credenciais_equipe TO plataforma
  USING (true) WITH CHECK (true);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON credenciais_equipe TO plataforma;
--> statement-breakpoint
CREATE POLICY codigos_recuperacao_equipe_plataforma ON codigos_recuperacao_equipe TO plataforma
  USING (true) WITH CHECK (true);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE (usado_em), DELETE ON codigos_recuperacao_equipe TO plataforma;
--> statement-breakpoint

-- ---------------------------------------------------------------- tenants e auditoria
-- O resolvedor passa a ler nome e subdomínio (lista de lojas do painel).
GRANT SELECT (nome, subdominio) ON tenants TO resolvedor_acesso;
--> statement-breakpoint
-- Eventos de login do lojista entram na auditoria da plataforma, só nas formas fixas abaixo.
DROP POLICY auditoria_plataforma_negacao_lojista ON auditoria_plataforma;
--> statement-breakpoint
CREATE POLICY auditoria_plataforma_eventos_lojista ON auditoria_plataforma FOR INSERT
  TO resolvedor_acesso
  WITH CHECK (
    ator_tipo = 'lojista'
    AND acao IN ('acesso.negado', 'auth.entrou', 'auth.falhou', 'auth.saiu', 'convite.usado')
  );
--> statement-breakpoint

-- ---------------------------------------------------------------- funções
-- Hash da senha para conferir no login. Linha vazia para e-mail inexistente ou sem senha
-- (a API confere contra um hash fictício para manter o tempo de resposta).
CREATE FUNCTION credencial_lojista_para_login(p_email text)
  RETURNS TABLE (usuario_id uuid, hash_senha text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
  SELECT u.id, c.hash_senha
    FROM public.usuarios_lojista u
    JOIN public.credenciais_lojista c ON c.usuario_id = u.id
   WHERE u.email = lower(p_email);
$$;
--> statement-breakpoint
-- Consome o convite e grava a primeira senha. Atômico: o UPDATE condicional só marca um convite
-- aberto, válido e não usado. Nunca sobrescreve: se o usuário já tem senha, nada é gravado e a
-- função devolve NULL (o convite fica usado).
CREATE FUNCTION definir_senha_por_convite(
  p_token_hash text,
  p_hash_senha text,
  p_request_id text,
  p_ip inet
)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
DECLARE
  v_usuario uuid;
  v_loja uuid;
  v_gravou integer;
BEGIN
  IF p_token_hash IS NULL OR p_hash_senha IS NULL OR p_hash_senha NOT LIKE '$argon2id$%' THEN
    RAISE EXCEPTION 'convite inválido' USING ERRCODE = '22023';
  END IF;

  UPDATE public.convites_lojista
     SET usado_em = now()
   WHERE token_hash = p_token_hash
     AND usado_em IS NULL
     AND revogado_em IS NULL
     AND expira_em > now()
  RETURNING usuario_id, tenant_id INTO v_usuario, v_loja;

  IF v_usuario IS NULL THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.credenciais_lojista (usuario_id, hash_senha)
  VALUES (v_usuario, p_hash_senha)
  ON CONFLICT (usuario_id) DO NOTHING;
  GET DIAGNOSTICS v_gravou = ROW_COUNT;

  INSERT INTO public.auditoria_plataforma (ator_tipo, ator_id, acao, alvo, dados, request_id, ip)
  VALUES (
    'lojista',
    v_usuario,
    'convite.usado',
    'loja:' || v_loja,
    jsonb_build_object('status_novo', CASE WHEN v_gravou = 1 THEN 'senha_definida' ELSE 'ja_tinha_senha' END),
    left(p_request_id, 64),
    p_ip
  );

  RETURN CASE WHEN v_gravou = 1 THEN v_usuario ELSE NULL END;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION registrar_auth_lojista(
  p_usuario_id uuid,
  p_acao text,
  p_motivo text,
  p_request_id text,
  p_ip inet
)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_usuario_id IS NULL OR p_acao NOT IN ('auth.entrou', 'auth.falhou', 'auth.saiu')
     OR (p_motivo IS NOT NULL AND p_motivo NOT IN ('senha_incorreta')) THEN
    RAISE EXCEPTION 'evento de login inválido' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.auditoria_plataforma (ator_tipo, ator_id, acao, dados, request_id, ip)
  VALUES (
    'lojista',
    p_usuario_id,
    p_acao,
    jsonb_strip_nulls(jsonb_build_object('motivo', p_motivo)),
    left(p_request_id, 64),
    p_ip
  );
END;
$$;
--> statement-breakpoint
-- Para GET /painel/auth/sessao (papel "login_lojista", não o "app": o código de loja e o worker
-- não leem e-mail nem lojas de outros usuários).
CREATE FUNCTION lojista_por_id(p_usuario_id uuid)
  RETURNS TABLE (id uuid, nome text, email text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
  SELECT u.id, u.nome, u.email FROM public.usuarios_lojista u WHERE u.id = p_usuario_id;
$$;
--> statement-breakpoint
CREATE FUNCTION painel_lojas_do_usuario(p_usuario_id uuid)
  RETURNS TABLE (tenant_id uuid, nome text, subdominio text, papel text, status text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
  SELECT m.tenant_id, t.nome, t.subdominio, m.papel, t.status
    FROM public.membros_loja m
    JOIN public.tenants t ON t.id = m.tenant_id
   WHERE m.usuario_id = p_usuario_id
   ORDER BY t.nome;
$$;
--> statement-breakpoint
-- Trocar o dono exige que o novo dono tenha CREATE no schema: concedido só durante a troca.
GRANT CREATE ON SCHEMA public TO resolvedor_acesso;
--> statement-breakpoint
ALTER FUNCTION credencial_lojista_para_login(text) OWNER TO resolvedor_acesso;
--> statement-breakpoint
ALTER FUNCTION definir_senha_por_convite(text, text, text, inet) OWNER TO resolvedor_acesso;
--> statement-breakpoint
ALTER FUNCTION registrar_auth_lojista(uuid, text, text, text, inet) OWNER TO resolvedor_acesso;
--> statement-breakpoint
ALTER FUNCTION lojista_por_id(uuid) OWNER TO resolvedor_acesso;
--> statement-breakpoint
ALTER FUNCTION painel_lojas_do_usuario(uuid) OWNER TO resolvedor_acesso;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM resolvedor_acesso;
--> statement-breakpoint
REVOKE ALL ON FUNCTION credencial_lojista_para_login(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION definir_senha_por_convite(text, text, text, inet) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION registrar_auth_lojista(uuid, text, text, text, inet) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION lojista_por_id(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION painel_lojas_do_usuario(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION credencial_lojista_para_login(text) TO login_lojista;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION definir_senha_por_convite(text, text, text, inet) TO login_lojista;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION registrar_auth_lojista(uuid, text, text, text, inet) TO login_lojista;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION lojista_por_id(uuid) TO login_lojista;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION painel_lojas_do_usuario(uuid) TO login_lojista;
