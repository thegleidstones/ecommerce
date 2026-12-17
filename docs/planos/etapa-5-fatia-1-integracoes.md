# Etapa 5, fatia 1: integrações por loja (base para o gateway real)

## Context
A etapa 4 fechou em 17/12/2026 (commit edf2b74). A próxima é a **etapa 5** (pagamentos, frete e fiscal; ARQUITETURA §8.2–8.4). Hoje o provedor de pagamento é **global**: `PROVEDOR_PAGAMENTO` (só `falso`) é injetado por `PROVEDOR_PAGAMENTO` (`apps/api/src/modules/pagamentos/pagamentos.module.ts`). Mas o dinheiro vai direto para a conta do lojista (§8.2), então cada loja precisa das **próprias credenciais, cifradas**, com teste de conexão e status (§8 introdução; skill `novo-adaptador-integracao`, passo 2).

Decidido com o usuário em 17/12/2026: a etapa 5 começa por essa base (ainda com o provedor falso); o primeiro gateway real é o **Asaas** (chave de API); ainda não há conta de sandbox (testes com respostas gravadas).

### Divisão proposta da etapa 5 (registrar em `docs/planos/etapa-5-pagamentos-frete-fiscal.md`)
1. **Fatia 1 (esta):** integrações por loja na API: tabela, credenciais cifradas, provedor resolvido por loja, rotas, teste de conexão pela fila. Só API e testes.
2. Fatia 2: tela "Integrações" no painel (conectar, testar, ativar).
3. Fatia 3: adaptador Asaas, Pix (cobrança, consulta, webhook com o token da conta, BR Code), com servidor falso do Asaas nos testes.
4. Depois (planejar quando chegar): cartão no Asaas (tokenização, CSP do `(checkout)`), Turnstile real, conciliação e estorno das divergências, Melhor Envio (frete), fiscal (NF-e). Mercado Pago (OAuth) depois do Asaas.

## Decisões desta fatia
- **Tabela `integracoes_loja`** (migração `0019_integracoes_loja`, skill `nova-tabela-multitenant`): `id`, `tenant_id`, `categoria` (por ora só `pagamento`, CHECK ampliável), `provedor` (texto, CHECK `falso`), `ambiente` (`sandbox`|`producao`), `credenciais_cifradas` (texto, nulo para o falso), `credencial_dica` (ex.: últimos 4 caracteres, nunca o segredo), `ativa`, `status_conexao` (`nao_testada`|`ok`|`falhou`), `erro_codigo`, `testada_em`, marcas de tempo. Únicos: `(tenant_id, categoria, provedor)` e parcial `(tenant_id, categoria) where ativa`. RLS forçada; só o papel `app`; sem DELETE; UPDATE só por coluna.
- **Cifra:** `CofreSegredos` (`apps/api/src/infra/auth/cofre-segredos.ts`) com contexto `integracao:<tenant>:<categoria>:<provedor>` (AAD): a credencial de uma loja não decifra noutra linha. O worker passa a precisar de `CHAVE_SEGREDOS` (config e `docker-compose.apps.yml`). Decifrada só na hora de montar o adaptador; nunca em log, evento, auditoria ou resposta (`redact` do logger para o campo `credenciais`).
- **Provedor por loja:** a interface `ProvedorPagamento` ganha `testarConexao()`. Novo `ResolvedorProvedorPagamento` (`modules/pagamentos/`) com `daLoja(tenantId)` (integração ativa) e `daLoja(tenantId, provedor)` (para cobranças antigas, webhook e reconsulta depois de trocar de provedor), lendo sob RLS na loja do contexto e montando o adaptador por uma `FabricaProvedorPagamento` registrada por nome. Substitui `@Inject(PROVEDOR_PAGAMENTO)` em `checkout.service.ts`, `cobranca-pedido.consumidor.ts`, `confirmacao-pagamento.service.ts`, `webhooks-pagamento.service.ts`, `webhook-falso.consumidor.ts` e na expiração. O webhook continua `POST /webhooks/pagamentos/<provedor>/:tenantId`, agora validado pelo adaptador **daquela loja** (o Asaas usa token por conta).
- **Sem integração ativa:** o checkout responde 409 `pagamento_indisponivel` (no contrato) antes da trava, e a loja mostra um aviso. Sem fallback silencioso para o falso.
- **Falso:** conecta sem credencial; só aceito onde os falsos são permitidos (fora de produção, ou `PERMITIR_ADAPTADORES_FALSOS=sim`); a regra sai da variável `PROVEDOR_PAGAMENTO`, que é removida da configuração (e do `.env.example` e compose). A semente ativa o falso nas lojas Aurora e Brisa.
- **Teste de conexão pela fila** (regra: terceiros só em fila): `POST .../testar` grava `status_conexao = nao_testada` e o evento `integracao.teste_solicitado` (só ids) no outbox na mesma transação (skill `novo-evento-outbox`); o consumidor no worker chama `testarConexao` fora de transação e grava `ok`/`falhou` com `erro_codigo` normalizado. Guardado pelo estado (ignora se a integração mudou depois do pedido de teste: compara `atualizado_em`).
- **Rotas (painel, `modules/integracoes`, skill `novo-modulo-nestjs`):** `GET /painel/integracoes`, `PUT /painel/integracoes/pagamento/:provedor` (conectar ou trocar credenciais; volta a `nao_testada`), `POST .../:provedor/testar` (202), `POST .../:provedor/ativar` (exige `status_conexao = ok`; desativa a anterior na mesma transação), `POST .../:provedor/desativar`. Respostas sem segredo: `configurada`, `credencialDica`, status, datas.
- **Permissão:** nova `integracoes.gerir`, **só o dono** (define para onde vai o dinheiro). Auditoria em toda escrita (`integracao.conectada`, `.testada`, `.ativada`, `.desativada`), com as chaves novas `provedor`, `categoria` e `ambiente` em `CHAVES_PERMITIDAS` (`apps/api/src/infra/auditoria/auditoria.ts`).
- **Contrato primeiro:** `packages/contratos/src/integracoes/` com `provedorPagamentoSchema` (`falso`), `conectarIntegracaoSchema` (discriminado por provedor; falso = `{}`), `integracaoRespostaSchema`, o motivo `pagamento_indisponivel` e a permissão em `acesso/acesso.ts`.
- Frete continua global (`PROVEDOR_FRETE`) até o Melhor Envio; a tabela já aceita a categoria quando ele vier.

## Arquivos principais
- `packages/contratos/src/integracoes/*`, `packages/contratos/src/acesso/acesso.ts`, `packages/contratos/src/index.ts`
- `apps/api/drizzle/0019_integracoes_loja.sql`, `apps/api/src/infra/banco/schema/integracoes.ts` (+ `index.ts`), `semente/semente.ts`
- `apps/api/src/modules/integracoes/` (controller, service, consumidor do teste, testes)
- `apps/api/src/modules/pagamentos/` (`provedor-pagamento.ts`, `pagamentos.module.ts`, resolvedor, falso com `testarConexao`, os consumidores listados acima)
- `apps/api/src/modules/vitrine/checkout.service.ts`, `apps/loja/src/lib/checkout.ts` (aviso de `pagamento_indisponivel`)
- `apps/api/src/config/configuracao.ts` (+ spec), `apps/api/.env.example`, `infra/docker-compose.apps.yml`, `infra/.env.example`
- Auth: mover `CofreSegredos` para ser provido também no worker (hoje só em `infra/auth/auth.module.ts`)

## Testes
- Unitários: resolvedor (ativa, por nome, sem integração, falso recusado em produção), cofre com AAD de outra loja falhando, schemas do contrato, permissão só do dono.
- e2e (`pnpm --filter @ecommerce/api test:e2e`): rotas (conectar, testar pela fila com `publicarLote()`, ativar exige `ok`, só uma ativa), gerente 403, resposta e auditoria sem segredo, **isolamento** (loja A não lê nem altera a integração da B; credencial da A não decifra na B), checkout sem integração dá 409, e o fluxo atual (Pix falso, webhook, expiração) passando com o falso ativado pela integração. Ajustar o apoio dos e2e para ativar o falso nas lojas criadas.

## Verificação
1. Skill `docker-subir-etapa` (Postgres, Redis; MinIO não é necessário).
2. `pnpm --filter @ecommerce/api db:migrate` e `db:seed`.
3. `pnpm turbo run lint typecheck test build --filter=...[origin/main]` e `pnpm format:check`.
4. `pnpm --filter @ecommerce/api test:e2e` (suíte inteira, inclui isolamento).
5. Com réplicas (`--scale api=2 --scale worker=2 --scale loja=2`): fumaças da API e da loja (pedido → Pix simulado → "Pagamento confirmado").
6. `seguranca-revisor` antes do commit (memória). Commit: "Pagamentos (5, fatia 1): integrações por loja com credenciais cifradas". Depois, skill `docker-parar-tudo`.

## Docs
- Plano copiado para `docs/planos/etapa-5-fatia-1-integracoes.md`; divisão da etapa em `docs/planos/etapa-5-pagamentos-frete-fiscal.md`.
- Decisão nova `docs/decisoes/0008-integracoes-pagamentos.md` (tabela, cifra, resolvedor, permissão, 409 sem integração, teste pela fila). Atualizar `docs/integracoes/pagamento-falso.md` (como ligar) e as pendências da 0006 que esta fatia toca (adaptadores falsos fora de produção, `redact`).
