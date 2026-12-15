---
name: nova-tabela-multitenant
description: Cria ou altera uma tabela do domínio com tenant_id, RLS, índices e teste de isolamento entre lojas. Use ao criar migrações e tabelas novas.
---
# Nova tabela multi-tenant

Leia docs/ARQUITETURA.md (seções 5 e 9) antes de começar. Use o modelo em `template.sql`.

## Passos
1. Toda tabela de dados de loja tem `tenant_id uuid NOT NULL` referenciando `tenants(id)`.
2. Ative `ENABLE ROW LEVEL SECURITY` e `FORCE ROW LEVEL SECURITY`, com política `USING` e `WITH CHECK` lendo `app.tenant_id`.
3. A aplicação conecta com um papel que NÃO é dono das tabelas e NÃO tem BYPASSRLS. A loja é definida por transação (`SET LOCAL app.tenant_id = ...`).
4. Índices começam por `tenant_id`. Tabelas de crescimento contínuo (eventos, logs, movimentações) são particionadas por data.
5. Migração em duas etapas (adicionar, migrar dados, remover) e reversível. Nunca renomear ou remover coluna em uso na mesma versão.
6. Trigger de `updated_at` quando a tabela tiver essa coluna. Regra de negócio fica no NestJS, não em trigger.
7. Escreva o teste de isolamento: com a loja A, ler, alterar e apagar linha da loja B retorna zero linhas; gravar com `tenant_id` da B é rejeitado; sem loja definida nada aparece.
8. Confira as consultas críticas com `EXPLAIN` (sem varredura completa).

## Exceções
Tabelas globais (planos, catálogo de provedores) não têm `tenant_id`, mas devem ser somente leitura para o papel da aplicação.
Acesso entre lojas (processos de sistema, como o publicador do outbox) usa um papel próprio e restrito, nunca o da API.
