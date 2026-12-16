-- Negações de acesso do lojista (sem vínculo, sem permissão, loja suspensa) vão para a
-- auditoria_plataforma (decisão de 15/12/2026, doc 0002). O papel "app" não ganha acesso à tabela:
-- só executa esta função, que grava uma única forma de linha (lojista, acesso.negado, motivo fixo).

-- O dono das funções de acesso só insere negações de lojista, só nas colunas necessárias.
CREATE POLICY auditoria_plataforma_negacao_lojista ON auditoria_plataforma FOR INSERT TO resolvedor_acesso
  WITH CHECK (ator_tipo = 'lojista' AND acao = 'acesso.negado');
--> statement-breakpoint
GRANT INSERT (ator_tipo, ator_id, acao, alvo, dados, request_id, ip) ON auditoria_plataforma TO resolvedor_acesso;
--> statement-breakpoint
CREATE FUNCTION registrar_negacao_lojista(
  p_usuario_id uuid,
  p_motivo text,
  p_alvo text,
  p_loja_pedida uuid,
  p_request_id text,
  p_ip inet
)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_usuario_id IS NULL OR p_motivo IS NULL
     OR p_motivo NOT IN ('sem_vinculo', 'sem_permissao', 'loja_suspensa') THEN
    RAISE EXCEPTION 'negação de lojista inválida' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.auditoria_plataforma (ator_tipo, ator_id, acao, alvo, dados, request_id, ip)
  VALUES (
    'lojista',
    p_usuario_id,
    'acesso.negado',
    left(p_alvo, 200),
    jsonb_strip_nulls(jsonb_build_object('motivo', p_motivo, 'loja_pedida', p_loja_pedida)),
    left(p_request_id, 64),
    p_ip
  );
END;
$$;
--> statement-breakpoint
-- Trocar o dono exige que o novo dono tenha CREATE no schema: concedido só durante a troca.
GRANT CREATE ON SCHEMA public TO resolvedor_acesso;
--> statement-breakpoint
ALTER FUNCTION registrar_negacao_lojista(uuid, text, text, uuid, text, inet) OWNER TO resolvedor_acesso;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM resolvedor_acesso;
--> statement-breakpoint
REVOKE ALL ON FUNCTION registrar_negacao_lojista(uuid, text, text, uuid, text, inet) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION registrar_negacao_lojista(uuid, text, text, uuid, text, inet) TO app;
