-- Troca de senha do lojista já logado (etapa 6, fatia 3b; decisão 0003). A API confere a senha atual;
-- aqui a troca só vale se o hash ainda é o que ela conferiu (outra troca no meio do caminho: false).
CREATE FUNCTION trocar_senha_lojista(
  p_usuario_id uuid,
  p_hash_atual text,
  p_hash_novo text,
  p_request_id text,
  p_ip inet
)
  RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_usuario_id IS NULL OR p_hash_atual IS NULL OR p_hash_novo IS NULL
     OR p_hash_novo NOT LIKE '$argon2id$%' THEN
    RAISE EXCEPTION 'troca de senha inválida' USING ERRCODE = '22023';
  END IF;
  -- Mesma trava dos links de redefinição (migração 0034).
  PERFORM pg_advisory_xact_lock(hashtextextended('senha:' || p_usuario_id, 0));

  PERFORM 1 FROM public.credenciais_lojista c
   WHERE c.usuario_id = p_usuario_id AND c.hash_senha = p_hash_atual;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  PERFORM public.aplicar_troca_senha(p_usuario_id, p_hash_novo, 'painel', p_request_id, p_ip);
  RETURN true;
END;
$$;
--> statement-breakpoint
-- Trocar o dono exige que o novo dono tenha CREATE no schema: concedido só durante a troca.
GRANT CREATE ON SCHEMA public TO resolvedor_acesso;
--> statement-breakpoint
ALTER FUNCTION trocar_senha_lojista(uuid, text, text, text, inet) OWNER TO resolvedor_acesso;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM resolvedor_acesso;
--> statement-breakpoint
REVOKE ALL ON FUNCTION trocar_senha_lojista(uuid, text, text, text, inet) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION trocar_senha_lojista(uuid, text, text, text, inet) TO login_lojista;
