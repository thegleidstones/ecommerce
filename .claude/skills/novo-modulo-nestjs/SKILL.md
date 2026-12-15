---
name: novo-modulo-nestjs
description: Cria um módulo NestJS do monólito modular (controller, serviço, DTOs, guards, contexto da loja e testes). Use ao adicionar um domínio novo ou uma funcionalidade grande.
---
# Novo módulo NestJS

Leia docs/ARQUITETURA.md (seções 2, 4, 5 e 9).

## Estrutura
```
src/modules/<nome>/
  <nome>.module.ts
  <nome>.controller.ts
  <nome>.service.ts
  dto/            (tipos e validação a partir dos schemas Zod de packages/contratos)
  entities/ ou repositories/
  tests/          (unitários e de integração)
```

## Regras
1. Um módulo por domínio, sem dependência circular. Comunicação entre módulos por serviços exportados e por eventos (outbox), nunca por acesso direto às tabelas de outro módulo.
2. Contexto da loja por requisição (AsyncLocalStorage), propagado ao banco com `SET LOCAL app.tenant_id` na transação. Nenhuma consulta fora desse contexto.
3. Contrato primeiro: toda entrada é validada com o schema Zod de `packages/contratos`, o mesmo usado nos formulários. Resposta sem campos internos ou segredos.
4. Guards: autenticação, papel (lojista, equipe do Master) e plano e recursos liberados (consulta ao ponto único de limites). Rotas do Master são separadas das do lojista.
5. Operações que disparam efeitos externos gravam um evento no outbox na mesma transação (use a skill novo-evento-outbox).
6. Logs estruturados com loja e identificador da requisição. Nunca registrar segredos nem dados pessoais completos.
7. Tabelas novas seguem a skill nova-tabela-multitenant. Integrações seguem novo-adaptador-integracao.
8. Testes: unitários do serviço, integração com Postgres real (Testcontainers) e o teste de isolamento entre lojas para cada rota nova.
