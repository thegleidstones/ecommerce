-- Vitrine (decisão 0005): resolução do endereço (Host) para a loja, antes de haver loja no contexto.
-- O papel "app" só lê a linha de tenants da loja da transação; esta função SECURITY DEFINER
-- devolve só id e status a partir do subdomínio. A API normaliza e valida o subdomínio antes.
-- Domínio próprio (tabela dominios) entra depois, numa função irmã.

CREATE FUNCTION loja_por_subdominio(p_subdominio text)
  RETURNS TABLE (tenant_id uuid, status text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
  SELECT t.id, t.status
    FROM public.tenants t
   WHERE t.subdominio = lower(p_subdominio);
$$;
--> statement-breakpoint
-- Trocar o dono exige que o novo dono tenha CREATE no schema: concedido só durante a troca.
GRANT CREATE ON SCHEMA public TO resolvedor_acesso;
--> statement-breakpoint
ALTER FUNCTION loja_por_subdominio(text) OWNER TO resolvedor_acesso;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM resolvedor_acesso;
--> statement-breakpoint
REVOKE ALL ON FUNCTION loja_por_subdominio(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION loja_por_subdominio(text) TO app;
