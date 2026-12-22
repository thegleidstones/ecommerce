CREATE TABLE "redefinicoes_senha" (
	"id" uuid PRIMARY KEY NOT NULL,
	"usuario_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expira_em" timestamp with time zone NOT NULL,
	"usado_em" timestamp with time zone,
	"revogado_em" timestamp with time zone,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "redefinicoes_senha" ADD CONSTRAINT "redefinicoes_senha_usuario_id_usuarios_lojista_id_fk" FOREIGN KEY ("usuario_id") REFERENCES "public"."usuarios_lojista"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "redefinicoes_senha_token_hash_key" ON "redefinicoes_senha" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "redefinicoes_senha_usuario_idx" ON "redefinicoes_senha" USING btree ("usuario_id","criado_em");--> statement-breakpoint
-- Redefinir a senha do lojista por link e aviso de senha alterada (etapa 6, fatia 3b; decisões 0003 e
-- 0010). Tabela global (a senha é do usuário) e sem acesso para nenhum papel da aplicação: só o dono
-- das funções abaixo, e só nas colunas que elas usam.
ALTER TABLE redefinicoes_senha ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE redefinicoes_senha FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY redefinicoes_senha_resolvedor_leitura ON redefinicoes_senha FOR SELECT
  TO resolvedor_acesso USING (true);
--> statement-breakpoint
CREATE POLICY redefinicoes_senha_resolvedor_gravacao ON redefinicoes_senha FOR INSERT
  TO resolvedor_acesso WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY redefinicoes_senha_resolvedor_consumo ON redefinicoes_senha FOR UPDATE
  TO resolvedor_acesso USING (true) WITH CHECK (true);
--> statement-breakpoint
GRANT SELECT (id, usuario_id, token_hash, expira_em, usado_em, revogado_em, criado_em),
  INSERT (id, usuario_id, token_hash, expira_em),
  UPDATE (usado_em, revogado_em) ON redefinicoes_senha TO resolvedor_acesso;
--> statement-breakpoint
CREATE POLICY credenciais_lojista_resolvedor_troca ON credenciais_lojista FOR UPDATE
  TO resolvedor_acesso USING (true) WITH CHECK (true);
--> statement-breakpoint
GRANT SELECT (updated_at), UPDATE (hash_senha) ON credenciais_lojista TO resolvedor_acesso;
--> statement-breakpoint
-- O resolvedor grava no outbox só os dois eventos de senha, e não lê nada dele.
CREATE POLICY outbox_eventos_senha ON outbox_eventos FOR INSERT TO resolvedor_acesso
  WITH CHECK (tipo IN ('senha.redefinicao_solicitada', 'senha.alterada'));
--> statement-breakpoint
GRANT INSERT (tenant_id, tipo, agregado_id, dados, chave_idempotencia) ON outbox_eventos
  TO resolvedor_acesso;
--> statement-breakpoint
DROP POLICY auditoria_plataforma_eventos_lojista ON auditoria_plataforma;
--> statement-breakpoint
CREATE POLICY auditoria_plataforma_eventos_lojista ON auditoria_plataforma FOR INSERT
  TO resolvedor_acesso
  WITH CHECK (
    ator_tipo = 'lojista'
    AND acao IN (
      'acesso.negado', 'auth.entrou', 'auth.falhou', 'auth.saiu', 'convite.usado',
      'senha.redefinicao_solicitada', 'senha.alterada'
    )
  );
--> statement-breakpoint

-- ---------------------------------------------------------------- funções
-- Pedido de link. Não devolve nada: quem chama não descobre se o e-mail tem conta. Sem senha (o
-- caminho é o convite), sem loja (o evento precisa de uma) ou com 3 links abertos na última
-- hora, nada é gravado. Usados e revogados não contam: depois de uma troca feita por outra pessoa, o
-- dono ainda consegue pedir um link. A trava por usuário faz o teto valer também com pedidos simultâneos.
CREATE FUNCTION solicitar_redefinicao_senha(
  p_email text,
  p_id uuid,
  p_token_hash text,
  p_request_id text,
  p_ip inet
)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
DECLARE
  v_usuario uuid;
  v_loja uuid;
BEGIN
  IF p_id IS NULL OR p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'redefinição inválida' USING ERRCODE = '22023';
  END IF;

  SELECT u.id INTO v_usuario
    FROM public.usuarios_lojista u
    JOIN public.credenciais_lojista c ON c.usuario_id = u.id
   WHERE u.email = lower(p_email);
  IF v_usuario IS NULL THEN
    RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('senha:' || v_usuario, 0));

  SELECT m.tenant_id INTO v_loja
    FROM public.membros_loja m
   WHERE m.usuario_id = v_usuario
   ORDER BY m.tenant_id
   LIMIT 1;
  IF v_loja IS NULL OR (
    SELECT count(*) FROM public.redefinicoes_senha r
     WHERE r.usuario_id = v_usuario
       AND r.usado_em IS NULL
       AND r.revogado_em IS NULL
       AND r.criado_em > now() - interval '1 hour'
  ) >= 3 THEN
    RETURN;
  END IF;

  INSERT INTO public.redefinicoes_senha (id, usuario_id, token_hash, expira_em)
  VALUES (p_id, v_usuario, p_token_hash, now() + interval '1 hour');
  INSERT INTO public.auditoria_plataforma (ator_tipo, ator_id, acao, dados, request_id, ip)
  VALUES ('lojista', v_usuario, 'senha.redefinicao_solicitada', '{}', left(p_request_id, 64), p_ip);
  INSERT INTO public.outbox_eventos (tenant_id, tipo, agregado_id, dados, chave_idempotencia)
  VALUES (
    v_loja,
    'senha.redefinicao_solicitada',
    p_id,
    jsonb_build_object('redefinicaoId', p_id),
    'senha.redefinicao_solicitada:' || p_id
  );
END;
$$;
--> statement-breakpoint
-- Parte comum das trocas de senha (link e, depois, a troca logado): hash, links abertos, auditoria e
-- evento. Interna: nenhum papel da aplicação a executa. Quem chama já tem a trava do usuário.
CREATE FUNCTION aplicar_troca_senha(
  p_usuario_id uuid,
  p_hash_senha text,
  p_origem text,
  p_request_id text,
  p_ip inet
)
  RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, public
AS $$
DECLARE
  v_loja uuid;
BEGIN
  UPDATE public.credenciais_lojista SET hash_senha = p_hash_senha WHERE usuario_id = p_usuario_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'usuário sem senha' USING ERRCODE = '22023';
  END IF;

  UPDATE public.redefinicoes_senha
     SET revogado_em = now()
   WHERE usuario_id = p_usuario_id AND usado_em IS NULL AND revogado_em IS NULL;

  INSERT INTO public.auditoria_plataforma (ator_tipo, ator_id, acao, dados, request_id, ip)
  VALUES (
    'lojista',
    p_usuario_id,
    'senha.alterada',
    jsonb_build_object('origem', p_origem),
    left(p_request_id, 64),
    p_ip
  );

  SELECT m.tenant_id INTO v_loja
    FROM public.membros_loja m
   WHERE m.usuario_id = p_usuario_id
   ORDER BY m.tenant_id
   LIMIT 1;
  -- Sem loja, a troca vale, mas o aviso não sai: todo evento carrega uma loja.
  IF v_loja IS NOT NULL THEN
    INSERT INTO public.outbox_eventos (tenant_id, tipo, agregado_id, dados, chave_idempotencia)
    VALUES (
      v_loja,
      'senha.alterada',
      p_usuario_id,
      jsonb_build_object('usuarioId', p_usuario_id),
      'senha.alterada:' || gen_random_uuid()
    );
  END IF;
END;
$$;
--> statement-breakpoint
-- Consome o link e troca a senha. A trava vem antes do UPDATE condicional: dois links do mesmo
-- usuário usados ao mesmo tempo não se travam um ao outro, e só o primeiro vale. NULL: não vale.
CREATE FUNCTION redefinir_senha_por_link(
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
BEGIN
  IF p_token_hash IS NULL OR p_hash_senha IS NULL OR p_hash_senha NOT LIKE '$argon2id$%' THEN
    RAISE EXCEPTION 'redefinição inválida' USING ERRCODE = '22023';
  END IF;

  SELECT r.usuario_id INTO v_usuario
    FROM public.redefinicoes_senha r WHERE r.token_hash = p_token_hash;
  IF v_usuario IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('senha:' || v_usuario, 0));

  UPDATE public.redefinicoes_senha
     SET usado_em = now()
   WHERE token_hash = p_token_hash
     AND usado_em IS NULL
     AND revogado_em IS NULL
     AND expira_em > now();
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  PERFORM public.aplicar_troca_senha(v_usuario, p_hash_senha, 'link', p_request_id, p_ip);
  RETURN v_usuario;
END;
$$;
--> statement-breakpoint
-- Destinatários dos dois e-mails, só para o papel "sistema" (worker), no molde de
-- convite_para_envio: a loja é a do job, e o usuário precisa ser membro dela.
CREATE FUNCTION redefinicao_para_envio(p_tenant_id uuid, p_redefinicao_id uuid, p_token_hash text)
  RETURNS TABLE (email text, expira_em timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
  SELECT u.email, r.expira_em
    FROM public.redefinicoes_senha r
    JOIN public.usuarios_lojista u ON u.id = r.usuario_id
    JOIN public.membros_loja m ON m.usuario_id = r.usuario_id AND m.tenant_id = p_tenant_id
   WHERE r.id = p_redefinicao_id
     AND r.token_hash = p_token_hash
     AND r.usado_em IS NULL
     AND r.revogado_em IS NULL
     AND r.expira_em > now();
$$;
--> statement-breakpoint
-- Só até 12 h depois da troca, como os outros e-mails. updated_at só muda com a senha.
CREATE FUNCTION senha_alterada_para_envio(p_tenant_id uuid, p_usuario_id uuid)
  RETURNS TABLE (email text, alterada_em timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
  SELECT u.email, c.updated_at
    FROM public.credenciais_lojista c
    JOIN public.usuarios_lojista u ON u.id = c.usuario_id
    JOIN public.membros_loja m ON m.usuario_id = c.usuario_id AND m.tenant_id = p_tenant_id
   WHERE c.usuario_id = p_usuario_id
     AND c.updated_at > now() - interval '12 hours';
$$;
--> statement-breakpoint
-- Trocar o dono exige que o novo dono tenha CREATE no schema: concedido só durante a troca.
GRANT CREATE ON SCHEMA public TO resolvedor_acesso;
--> statement-breakpoint
ALTER FUNCTION solicitar_redefinicao_senha(text, uuid, text, text, inet) OWNER TO resolvedor_acesso;
--> statement-breakpoint
ALTER FUNCTION aplicar_troca_senha(uuid, text, text, text, inet) OWNER TO resolvedor_acesso;
--> statement-breakpoint
ALTER FUNCTION redefinir_senha_por_link(text, text, text, inet) OWNER TO resolvedor_acesso;
--> statement-breakpoint
ALTER FUNCTION redefinicao_para_envio(uuid, uuid, text) OWNER TO resolvedor_acesso;
--> statement-breakpoint
ALTER FUNCTION senha_alterada_para_envio(uuid, uuid) OWNER TO resolvedor_acesso;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM resolvedor_acesso;
--> statement-breakpoint
REVOKE ALL ON FUNCTION solicitar_redefinicao_senha(text, uuid, text, text, inet) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION aplicar_troca_senha(uuid, text, text, text, inet) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION redefinir_senha_por_link(text, text, text, inet) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION redefinicao_para_envio(uuid, uuid, text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION senha_alterada_para_envio(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION solicitar_redefinicao_senha(text, uuid, text, text, inet) TO login_lojista;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION redefinir_senha_por_link(text, text, text, inet) TO login_lojista;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION redefinicao_para_envio(uuid, uuid, text) TO sistema;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION senha_alterada_para_envio(uuid, uuid) TO sistema;
