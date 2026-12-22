-- Convite do dono por e-mail (etapa 6, fatia 3a; decisões 0003 e 0010).
-- Destinatário e nome da loja, só para o papel "sistema", que só existe no worker: o "app" continua
-- sem ler e-mail de usuário. A loja é a do job, e o hash prova que quem chama conhece o token: um id
-- de outra loja, ou uma CHAVE_SEGREDOS trocada, não devolve nada.
CREATE FUNCTION convite_para_envio(p_tenant_id uuid, p_convite_id uuid, p_token_hash text)
  RETURNS TABLE (email text, loja_nome text, expira_em timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
  SELECT u.email, t.nome, c.expira_em
    FROM public.convites_lojista c
    JOIN public.usuarios_lojista u ON u.id = c.usuario_id
    JOIN public.tenants t ON t.id = c.tenant_id
   WHERE c.id = p_convite_id
     AND c.tenant_id = p_tenant_id
     AND c.token_hash = p_token_hash
     AND c.usado_em IS NULL
     AND c.revogado_em IS NULL
     AND c.expira_em > now();
$$;
--> statement-breakpoint
-- Trocar o dono exige que o novo dono tenha CREATE no schema: concedido só durante a troca.
GRANT CREATE ON SCHEMA public TO resolvedor_acesso;
--> statement-breakpoint
ALTER FUNCTION convite_para_envio(uuid, uuid, text) OWNER TO resolvedor_acesso;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM resolvedor_acesso;
--> statement-breakpoint
REVOKE ALL ON FUNCTION convite_para_envio(uuid, uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION convite_para_envio(uuid, uuid, text) TO sistema;
