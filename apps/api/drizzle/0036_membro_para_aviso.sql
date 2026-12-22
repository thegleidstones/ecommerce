-- Avisos da loja por e-mail (etapa 6, fatia 4a; decisão 0010).
-- E-mail e papel de um membro, só para o papel "sistema" (worker), no molde de convite_para_envio:
-- a loja é a do job. Quem ainda não criou a senha não recebe: um e-mail digitado errado no cadastro
-- receberia dados de vendas. Quem pode receber é decidido no código, pelo papel.
CREATE FUNCTION membro_para_aviso(p_tenant_id uuid, p_usuario_id uuid)
  RETURNS TABLE (email text, papel text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
  SELECT u.email, m.papel
    FROM public.membros_loja m
    JOIN public.usuarios_lojista u ON u.id = m.usuario_id
    JOIN public.credenciais_lojista c ON c.usuario_id = m.usuario_id
   WHERE m.tenant_id = p_tenant_id
     AND m.usuario_id = p_usuario_id;
$$;
--> statement-breakpoint
-- Trocar o dono exige que o novo dono tenha CREATE no schema: concedido só durante a troca.
GRANT CREATE ON SCHEMA public TO resolvedor_acesso;
--> statement-breakpoint
ALTER FUNCTION membro_para_aviso(uuid, uuid) OWNER TO resolvedor_acesso;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM resolvedor_acesso;
--> statement-breakpoint
REVOKE ALL ON FUNCTION membro_para_aviso(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION membro_para_aviso(uuid, uuid) TO sistema;
