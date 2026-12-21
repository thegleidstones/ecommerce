CREATE TABLE "envio_etiquetas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"envio_id" uuid NOT NULL,
	"volume" integer NOT NULL,
	"id_externo" text,
	"estado" text DEFAULT 'pendente' NOT NULL,
	"protocolo" text,
	"rastreio" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "envio_etiquetas_volume_key" UNIQUE("tenant_id","envio_id","volume"),
	CONSTRAINT "envio_etiquetas_externo_key" UNIQUE("tenant_id","id_externo"),
	CONSTRAINT "envio_etiquetas_volume" CHECK ("envio_etiquetas"."volume" between 0 and 99),
	CONSTRAINT "envio_etiquetas_estado_valido" CHECK ("envio_etiquetas"."estado" in ('pendente', 'no_carrinho', 'comprada', 'gerada', 'cancelada')),
	CONSTRAINT "envio_etiquetas_externo_coerente" CHECK (("envio_etiquetas"."estado" = 'pendente') = ("envio_etiquetas"."id_externo" is null)
        and ("envio_etiquetas"."id_externo" is null or "envio_etiquetas"."id_externo" ~ '^[A-Za-z0-9-]{1,64}$')),
	CONSTRAINT "envio_etiquetas_codigos" CHECK (("envio_etiquetas"."protocolo" is null or length("envio_etiquetas"."protocolo") <= 64)
        and ("envio_etiquetas"."rastreio" is null or length("envio_etiquetas"."rastreio") <= 64))
);
--> statement-breakpoint
CREATE TABLE "envios" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"pedido_id" uuid NOT NULL,
	"provedor" text NOT NULL,
	"servico_id" text NOT NULL,
	"nome" text NOT NULL,
	"transportadora" text,
	"volumes" jsonb NOT NULL,
	"documento_tipo" text NOT NULL,
	"nfe_chave" text,
	"estado" text DEFAULT 'solicitado' NOT NULL,
	"erro_codigo" text,
	"solicitado_em" timestamp with time zone NOT NULL,
	"cancelamento_solicitado_em" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "envios_tenant_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "envios_estado_valido" CHECK ("envios"."estado" in ('solicitado', 'comprado', 'gerado', 'cancelamento_solicitado',
        'cancelado', 'falhou', 'postado', 'entregue', 'nao_entregue')),
	CONSTRAINT "envios_documento_valido" CHECK ("envios"."documento_tipo" in ('nfe', 'declaracao')),
	CONSTRAINT "envios_nfe_coerente" CHECK (("envios"."documento_tipo" = 'nfe') = ("envios"."nfe_chave" is not null)
        and ("envios"."nfe_chave" is null or "envios"."nfe_chave" ~ '^[0-9]{44}$')),
	CONSTRAINT "envios_erro_codigo" CHECK ("envios"."erro_codigo" is null or "envios"."erro_codigo" ~ '^[a-z0-9_]{1,64}$'),
	CONSTRAINT "envios_cancelamento_coerente" CHECK ("envios"."estado" <> 'cancelamento_solicitado' or "envios"."cancelamento_solicitado_em" is not null),
	CONSTRAINT "envios_servico" CHECK (length("envios"."servico_id") between 1 and 64)
);
--> statement-breakpoint
ALTER TABLE "envio_etiquetas" ADD CONSTRAINT "envio_etiquetas_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "envio_etiquetas" ADD CONSTRAINT "envio_etiquetas_envio_fk" FOREIGN KEY ("tenant_id","envio_id") REFERENCES "public"."envios"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "envios" ADD CONSTRAINT "envios_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "envios" ADD CONSTRAINT "envios_pedido_fk" FOREIGN KEY ("tenant_id","pedido_id") REFERENCES "public"."pedidos"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "envios_pedido_vigente_key" ON "envios" USING btree ("tenant_id","pedido_id") WHERE "envios"."estado" <> 'cancelado';--> statement-breakpoint
CREATE INDEX "envios_tenant_pedido_idx" ON "envios" USING btree ("tenant_id","pedido_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "envios_solicitado_idx" ON "envios" USING btree ("solicitado_em") WHERE "envios"."estado" = 'solicitado';--> statement-breakpoint
CREATE INDEX "envios_cancelamento_idx" ON "envios" USING btree ("cancelamento_solicitado_em") WHERE "envios"."estado" = 'cancelamento_solicitado';--> statement-breakpoint
-- Etiqueta de envio (etapa 5, fatia 8d; decisão 0009). Acesso (skill nova-tabela-multitenant; matriz
-- em apps/api/test/isolamento/banco.e2e.spec.ts): só o app, com RLS forçado, sem DELETE (o envio
-- cancelado fica como histórico), UPDATE só nas colunas que mudam (nunca a loja, o pedido, o
-- provedor ou o volume).
ALTER TABLE envios ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE envios FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON envios TO app
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
GRANT SELECT, INSERT ON envios TO app;
--> statement-breakpoint
GRANT UPDATE (estado, erro_codigo, solicitado_em, cancelamento_solicitado_em) ON envios TO app;
--> statement-breakpoint
CREATE TRIGGER envios_updated_at BEFORE UPDATE ON envios
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE envio_etiquetas ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE envio_etiquetas FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON envio_etiquetas TO app
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
GRANT SELECT, INSERT ON envio_etiquetas TO app;
--> statement-breakpoint
GRANT UPDATE (id_externo, estado, protocolo, rastreio) ON envio_etiquetas TO app;
--> statement-breakpoint
CREATE TRIGGER envio_etiquetas_updated_at BEFORE UPDATE ON envio_etiquetas
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
-- Rede de segurança da compra e do cancelamento (resposta perdida, fila esgotada): o varredor lê só
-- ids, o estado e as marcas; nunca documento, chave da NF-e ou volumes.
CREATE POLICY envios_varredor ON envios FOR SELECT TO varredor_pedidos
  USING (estado in ('solicitado', 'cancelamento_solicitado'));
--> statement-breakpoint
GRANT SELECT (id, tenant_id, estado, solicitado_em, cancelamento_solicitado_em) ON envios TO varredor_pedidos;
--> statement-breakpoint
-- Envios em compra ou cancelamento há mais de 15 min e há menos de 7 dias, sem conclusão. Rodízio
-- entre lojas como nas outras varreduras, os mais antigos primeiro (até 1000). Devolve só
-- (loja, id): o job relê sob RLS.
CREATE FUNCTION envios_a_reconsultar(p_limite integer)
  RETURNS TABLE (tenant_id uuid, envio_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT v.tenant_id, v.id
    FROM (
      SELECT e.tenant_id, e.id, e.marca,
             row_number() OVER (PARTITION BY e.tenant_id ORDER BY e.marca) AS ordem
        FROM (
          SELECT g.tenant_id, g.id,
                 CASE WHEN g.estado = 'solicitado' THEN g.solicitado_em
                      ELSE g.cancelamento_solicitado_em END AS marca
            FROM public.envios g
           WHERE g.estado IN ('solicitado', 'cancelamento_solicitado')
        ) e
       WHERE e.marca <= now() - interval '15 minutes'
    ) v
   ORDER BY v.ordem, v.marca
   LIMIT least(greatest(p_limite, 1), 1000);
$$;
--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO varredor_pedidos;
--> statement-breakpoint
ALTER FUNCTION envios_a_reconsultar(integer) OWNER TO varredor_pedidos;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM varredor_pedidos;
--> statement-breakpoint
REVOKE ALL ON FUNCTION envios_a_reconsultar(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION envios_a_reconsultar(integer) TO app;
