-- Histórico do lojista com nomes (etapa 7, fatia 5b; decisão 0011).
-- Id e nome das pessoas da loja da transação, para o papel "app", que não lê usuarios_lojista. Sem
-- parâmetros de propósito: nenhum erro da API consegue pedir outra loja. Sem loja, não devolve nada.
CREATE FUNCTION pessoas_da_loja()
  RETURNS TABLE (id uuid, nome text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public
AS $$
  SELECT u.id, u.nome
    FROM public.membros_loja m
    JOIN public.usuarios_lojista u ON u.id = m.usuario_id
   WHERE m.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid;
$$;
--> statement-breakpoint
-- Trocar o dono exige que o novo dono tenha CREATE no schema: concedido só durante a troca.
GRANT CREATE ON SCHEMA public TO resolvedor_acesso;
--> statement-breakpoint
ALTER FUNCTION pessoas_da_loja() OWNER TO resolvedor_acesso;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM resolvedor_acesso;
--> statement-breakpoint
REVOKE ALL ON FUNCTION pessoas_da_loja() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION pessoas_da_loja() TO app;
