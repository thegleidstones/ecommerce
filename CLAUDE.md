# Plataforma SaaS de e-commerce (moda)

SaaS multi-tenant de lojas virtuais para lojistas de confecção, roupas e acessórios.
Documentação completa em `docs/ARQUITETURA.md`: leia só a seção relevante à tarefa, não o arquivo inteiro.

## Estrutura do monorepo (pnpm workspaces + Turborepo)
- `apps/api`: NestJS (inclui as migrações do banco). `apps/loja`: vitrine (Next.js). `apps/painel`: painel do lojista. `apps/master`: painel Master. `apps/site`: site comercial (estático); cadastro e contratação ficam em rotas públicas de `apps/painel`.
- `packages/contratos`: schemas (Zod) e tipos compartilhados entre API e telas. `packages/ui`: componentes e variáveis de design. `packages/config`: ESLint e TypeScript.
- `infra/`: docker compose e infraestrutura como código. `docs/`: arquitetura, decisões e especificações de integrações.
- Abra o Claude Code sempre na raiz. Cada pasta de app pode ter o próprio `CLAUDE.md` com regras específicas.

## Regra de ouro: contrato primeiro
- Todo dado que trafega entre API e telas é definido em `packages/contratos`. API e formulários usam o mesmo schema.
- Mudança de campo, rota ou evento começa pelo contrato, e o TypeScript deve apontar tudo que precisa ser ajustado.
- Mudança que atravessa camadas (banco, API, telas, busca, feeds, fiscal) segue a skill `novo-campo-ponta-a-ponta`.

## Prontidão para separar serviços (regras desde a Etapa 0)
Trocar de "tudo numa VM" para servidores separados deve ser só mudar onde as imagens rodam. Serviços que se separam: loja, API, worker e Redis (painéis são estáticos).
- Endereços finais desde o início (`api.`, `painel.`, `master.`, subdomínio das lojas), com proxy roteando por endereço.
- Aplicações sem estado: sessão, cache e contadores no Redis; arquivos no R2; logs na saída padrão.
- Configuração só por variáveis de ambiente. Nunca `localhost` ou caminhos fixos.
- Tarefas agendadas só no worker, com lock. Worker é a mesma imagem da API com outro comando.
- Migrações como etapa separada do deploy. Pool de conexões dimensionado para N réplicas.
- Health checks (vivo e pronto) e encerramento gracioso em todo serviço.
- Serviços conversam só por URL, nunca por arquivo ou memória compartilhada.
- Validação: a suíte de testes deve passar com 2 réplicas da API e 2 do worker (`docker compose --scale`).

## Stack
- Front: React + Next.js (mobile-first). Back-end: NestJS modular (monólito). Banco: PostgreSQL com RLS.
- Redis (cache e filas BullMQ), Typesense (busca), Cloudflare (CDN, R2), Docker. Nuvem ainda em decisão (AWS ou GCP).

## Regras inegociáveis
- Toda tabela de dados de loja tem `tenant_id` e política RLS. A API usa papel sem BYPASSRLS e define a loja por transação.
- Chaves de Redis, buscas no Typesense, caminhos no R2 e jobs sempre carregam a loja.
- Toda chamada a terceiros é idempotente, roda em fila e confirma o estado real na API do provedor.
- Nada de código do lojista no checkout. Dados de cartão nunca são guardados.
- Segredos nunca em log, no repositório ou em resposta de API.
- Eventos de negócio passam pelo outbox (mesma transação do dado).

## Como trabalhar
- Uma tarefa por sessão, com escopo pequeno. Planeje antes de mudanças grandes.
- Use as skills em `.claude/skills/` (nova tabela, novo módulo, novo adaptador, novo evento, fiscal, novo campo) e os agentes em `.claude/agents/`.
- Todo módulo novo traz testes, inclusive o de isolamento entre lojas.
- Rode apenas os testes do que mudou (ex.: `pnpm --filter api test`, `turbo run test --filter=...[origin/main]`), com saída reduzida.
- Regras tributárias e jurídicas não são decididas pelo código: registrar a dúvida em `docs/`.

## Comandos
(padrão esperado, confirmar e ajustar quando o projeto existir: `pnpm install`, `docker compose up -d` em `infra/`, `pnpm --filter api dev`, `pnpm --filter painel dev`, `turbo run lint test build`)

## Compact instructions
Ao compactar, preserve: decisões de arquitetura tomadas, arquivos alterados, resultados dos testes e pendências. Descarte exploração e saídas longas de comandos.
