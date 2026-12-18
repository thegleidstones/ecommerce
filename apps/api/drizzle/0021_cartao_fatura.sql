ALTER TABLE "cobrancas_falsas" DROP CONSTRAINT "cobrancas_falsas_status_valido";--> statement-breakpoint
ALTER TABLE "pagamentos" ADD COLUMN "url_pagamento" text;--> statement-breakpoint
ALTER TABLE "integracoes_loja" ADD COLUMN "metodos" text[] DEFAULT '{pix}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "pagamentos" ADD CONSTRAINT "pagamentos_url_so_cartao" CHECK ("pagamentos"."metodo" = 'cartao' or "pagamentos"."url_pagamento" is null);--> statement-breakpoint
ALTER TABLE "pagamentos" ADD CONSTRAINT "pagamentos_url_https" CHECK ("pagamentos"."url_pagamento" is null or ("pagamentos"."url_pagamento" like 'https://%' and length("pagamentos"."url_pagamento") <= 500));--> statement-breakpoint
ALTER TABLE "cobrancas_falsas" ADD CONSTRAINT "cobrancas_falsas_status_valido" CHECK ("cobrancas_falsas"."status" in ('pendente', 'pago', 'cancelado'));--> statement-breakpoint
ALTER TABLE "integracoes_loja" ADD CONSTRAINT "integracoes_loja_metodos_validos" CHECK ("integracoes_loja"."metodos"::text in ('{pix}', '{cartao}', '{pix,cartao}'));--> statement-breakpoint
-- Cartão pela fatura hospedada (etapa 5, fatia 4a). Acesso (skill nova-tabela-multitenant; matriz em
-- apps/api/test/isolamento/banco.e2e.spec.ts): o app grava a página de pagamento quando o provedor
-- responde (como o código Pix) e altera as formas de pagamento da integração (só o dono, pela API).
-- RLS das tabelas não muda; o varredor não lê as colunas novas.
GRANT UPDATE (url_pagamento) ON pagamentos TO app;
--> statement-breakpoint
GRANT UPDATE (metodos) ON integracoes_loja TO app;
