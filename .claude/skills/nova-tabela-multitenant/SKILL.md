---
name: nova-tabela-multitenant
description: Cria ou altera uma tabela do domínio com tenant_id, RLS, índices e teste de isolamento entre lojas. Use ao criar migrações e tabelas novas.
---
# Nova tabela multi-tenant

Leia docs/ARQUITETURA.md (seções 5 e 9) e docs/decisoes/0002-nucleo-multitenant.md antes de começar. Use o modelo em `template.sql`.

## Passos
1. Toda tabela de dados de loja tem `tenant_id uuid NOT NULL` referenciando `tenants(id)`.
2. Ative `ENABLE ROW LEVEL SECURITY` e `FORCE ROW LEVEL SECURITY`, com política `USING` e `WITH CHECK` lendo `app.tenant_id`. Toda política leva `TO <papel>` explícito: sem `TO`, ela vale para todos e se soma às dos outros papéis.
3. A aplicação conecta com um papel que NÃO é dono das tabelas e NÃO tem BYPASSRLS. A loja é definida por transação (`set_config('app.tenant_id', ..., true)`), sempre por `BancoLoja.transacao` (ou `BancoPlataforma.transacaoNaLoja` no Master).
4. Nenhum privilégio é concedido por padrão: a migração concede (`GRANT`) só o que cada papel precisa, e a matriz em `apps/api/test/isolamento/banco.e2e.spec.ts` registra o acesso esperado. Tabela fora da matriz faz o teste falhar.
5. Índices começam por `tenant_id`. Tabelas de crescimento contínuo (eventos, logs, movimentações) são particionadas por data; grant só na tabela mãe e `REVOKE ALL` mais RLS forçado em cada partição.
6. Migração em duas etapas (adicionar, migrar dados, remover) e reversível. Nunca renomear ou remover coluna em uso na mesma versão.
7. Trigger de `updated_at` quando a tabela tiver essa coluna. Regra de negócio fica no NestJS, não em trigger.
8. Escreva o teste de isolamento: com a loja A, ler, alterar e apagar linha da loja B retorna zero linhas; gravar com `tenant_id` da B é rejeitado; sem loja definida nada aparece.
9. Confira as consultas críticas com `EXPLAIN` (sem varredura completa).

## Exceções
Tabelas globais (planos, catálogo de provedores) não têm `tenant_id`, mas também têm RLS forçado, com políticas `TO <papel>`, e devem ser somente leitura para o papel da aplicação.
Acesso entre lojas (processos de sistema, como o publicador do outbox) usa um papel próprio e restrito (`sistema`), nunca o da API. O Master (`plataforma`) só vê todas as lojas em `tenants`; nas tabelas de loja, filtra pela loja escolhida.
Funções que precisam ler antes de haver loja (login, vínculos) são SECURITY DEFINER do papel `resolvedor_acesso`, com `search_path` fixo e EXECUTE só para quem precisa.
