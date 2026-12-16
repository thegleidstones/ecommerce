-- Loja suspensa: o lojista perde o acesso ao painel (decisão de 15/12/2026, doc 0002).
-- lojas_do_usuario passa a devolver o status da loja, para o GuardLojista decidir.

-- O dono das funções de acesso precisa ler só id e status das lojas.
CREATE POLICY tenants_resolvedor ON tenants FOR SELECT TO resolvedor_acesso
  USING (true);
--> statement-breakpoint
GRANT SELECT (id, status) ON tenants TO resolvedor_acesso;
--> statement-breakpoint

-- Mudar o tipo de retorno exige recriar a função (e refazer dono e permissões).
DROP FUNCTION lojas_do_usuario(uuid);
--> statement-breakpoint
CREATE FUNCTION lojas_do_usuario(p_usuario_id uuid)
  RETURNS TABLE (tenant_id uuid, papel text, status text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
  SELECT m.tenant_id, m.papel, t.status
    FROM public.membros_loja m
    JOIN public.tenants t ON t.id = m.tenant_id
   WHERE m.usuario_id = p_usuario_id;
$$;
--> statement-breakpoint
-- Trocar o dono exige que o novo dono tenha CREATE no schema: concedido só durante a troca.
GRANT CREATE ON SCHEMA public TO resolvedor_acesso;
--> statement-breakpoint
ALTER FUNCTION lojas_do_usuario(uuid) OWNER TO resolvedor_acesso;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM resolvedor_acesso;
--> statement-breakpoint
REVOKE ALL ON FUNCTION lojas_do_usuario(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION lojas_do_usuario(uuid) TO app;
