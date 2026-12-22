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
- Máquina com poucos recursos: no início de cada implementação, suba só os containers necessários (skill `docker-subir-etapa`); depois da revisão aprovada, dos testes passando e do commit, pare tudo (skill `docker-parar-tudo`).
- Rode apenas os testes do que mudou (ex.: `pnpm --filter api test`, `turbo run test --filter=...[origin/main]`), com saída reduzida.
- Regras tributárias e jurídicas não são decididas pelo código: registrar a dúvida em `docs/`.

## Comandos
Node 26 LTS e pnpm 12 (versão fixada em `packageManager`). Pacotes com escopo `@ecommerce/*`. Decisões da Etapa 0 em `docs/decisoes/0001-etapa-0.md`.
- Instalar: `pnpm install`. Dependências locais: `docker compose up -d` em `infra/` (Postgres, Redis, Typesense e MinIO, o armazenamento local no lugar do R2, preparado pelo `minio-init`).
- Variáveis: copie `apps/api/.env.example` para `apps/api/.env`, `apps/painel/.env.example` para `apps/painel/.env.local` e `apps/master/.env.example` para `apps/master/.env.local`. Origens da API: `CORS_ORIGINS` (painel) e `MASTER_ORIGINS` (só `/master/*`), sem repetir.
- Desenvolvimento: `pnpm --filter @ecommerce/api dev` (porta 3000), `pnpm --filter @ecommerce/api dev:worker`, `pnpm --filter @ecommerce/painel dev` (porta 3001), `pnpm --filter @ecommerce/master dev` (porta 3003).
- Verificar: `pnpm turbo run lint typecheck test build` (só o que mudou: `--filter=...[origin/main]`). Formatação: `pnpm format:check`.
- Testes e2e (inclui a suíte de isolamento entre lojas): `pnpm --filter @ecommerce/api test:e2e` com `REDIS_URL` definida e o Docker no ar (o Postgres sobe pelo Testcontainers). Os de imagens usam o MinIO do compose e são pulados se ele não estiver no ar.
- Dados de exemplo (lojas Aurora e Brisa, senha `desenvolvimento-local`): `pnpm --filter @ecommerce/api db:seed`. Decisões do núcleo multi-tenant em `docs/decisoes/0002-nucleo-multitenant.md`; autenticação em `docs/decisoes/0003-autenticacao.md` (banco local criado antes dela precisa do papel `login_lojista`); catálogo, estoque e imagens em `docs/decisoes/0004-catalogo.md`; pagamentos e frete por loja em `0008-integracoes-pagamentos.md` e `0009-frete.md`; painel Master em `0011-painel-master.md`.
- Primeiro administrador do Master, ou recuperar o acesso de um (`--recuperar`): `pnpm --filter @ecommerce/api equipe:admin --nome "Nome" --email pessoa@exemplo.com --url-master http://localhost:3003`, só em terminal interativo. No servidor, por `docker exec -it` (0011).
- E-mail ao comprador, convite do dono, senha e avisos ao lojista (só o worker): `EMAIL_PROVEDOR` `falso` (padrão, não envia) ou `resend`. Para ver os e-mails sem conta, `pnpm --filter @ecommerce/api demo:resend`. Decisões em `docs/decisoes/0010-email.md`.
- Réplicas: `docker compose -f docker-compose.yml -f docker-compose.apps.yml up -d --build --scale api=2 --scale worker=2 --scale loja=2` em `infra/` (exige `CHAVE_SEGREDOS`, `CHAVE_HMAC` e `CHAVE_VITRINE` em `infra/.env`), depois as fumaças com `API_URL_EXTERNA=http://api.localhost:8080` (API) e `LOJA_URL_EXTERNA=http://lojas.localhost:8080` (loja).
- Migrações (Drizzle, papel `migrador`, etapa separada do deploy): `pnpm --filter @ecommerce/api db:generate` e `db:migrate`.

## Compact instructions
Ao compactar, preserve: decisões de arquitetura tomadas, arquivos alterados, resultados dos testes e pendências. Descarte exploração e saídas longas de comandos.
