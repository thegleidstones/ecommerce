# Etapa 5, fatia 3a: preparação para o Asaas (webhook protegido, cliente na cobrança, contrato)

## Context
As fatias 1 e 2 da etapa 5 estão feitas (commits 7f7781c e ecade46): integrações por loja, credenciais cifradas, tela no painel, ainda só com o provedor falso. A próxima no plano (`docs/planos/etapa-5-pagamentos-frete-fiscal.md`) é o adaptador Asaas (Pix). A documentação oficial do Asaas (lida em 17/12/2026) e as pendências da decisão 0008 mostram que, antes do adaptador, falta preparar algumas coisas:
- **Cobrança exige cliente com CPF:** `POST /v3/payments` pede `customer`, e o cliente (`POST /v3/customers`) exige `name` e `cpfCnpj`. Hoje `NovaCobranca` não leva dado do comprador (o pedido já guarda `cliente_nome`, `cliente_cpf`, `cliente_email`).
- **Webhook antes da assinatura (risco M2 da 0008):** para validar com o token da loja, o webhook lê o banco antes de conferir a assinatura, e a rota não tem limite. A 0008 diz para resolver isso antes do Asaas.
- **Pendências baixas da 0008:** `erroCodigo` como texto livre no contrato; sem teto de pedidos de teste de conexão por loja (o Asaas tem limite de requisições).

Decidido com o usuário em 17/12/2026: dividir a fatia 3 em **3a (esta, preparação, sem provedor novo)** e **3b (adaptador Asaas)**; o webhook do Asaas será **criado automaticamente pela API** na conta do lojista (3b); já existe conta de sandbox do Asaas (3b terá um teste manual opcional, com a chave só no `.env` local).

> Nota da implementação (revisão de segurança): a contagem de falhas ficou pessimista (`antesDoWebhook` conta, `webhookAceito` desconta) no lugar de `conferirValor`/`registrarValor`, e IP desconhecido fica fora do balde global. A exclusão dos IPs oficiais do Asaas foi para a 3b (decisão 0008, pendências).

## O que entra na 3a

### 1. Cliente na cobrança (interface do provedor)
- `apps/api/src/modules/pagamentos/provedor-pagamento.ts`: `NovaCobranca` ganha `cliente: { nome: string; cpf: string; email: string }` (sem telefone: mínimo necessário, LGPD). Comentário: dado pessoal, nunca em log, evento ou erro.
- `cobranca-pedido.consumidor.ts`: `prepararCobranca` lê `clienteNome`, `clienteCpf`, `clienteEmail` do pedido (já sob RLS) e leva em `CobrancaAPedir`; `criarCobranca` recebe o cliente. O evento `pagamento.criado` continua só com ids e valor.
- `provedor-pagamento-falso.ts`: ignora o cliente (nada novo gravado em `cobrancas_falsas`).
- Logger: conferir que `cliente*`/`cpf` já estão no `redact` (`apps/api/src/infra/logs/logger.ts`); se não, incluir.

### 2. Webhook com teto antes do banco (M2)
- Rota genérica `POST /webhooks/pagamentos/:provedor/:tenantId` (`webhooks-pagamento.controller.ts`, hoje `falso/:tenantId`), com `provedor` validado por `provedorPagamentoSchema` (fora do contrato: 404) e `tenantId` UUID. A 3b só registra a fábrica do Asaas.
- Tetos em `LimitesService` (`apps/api/src/infra/auth/limites.service.ts`, reaproveitando `contar`, `resumo` e `chaveRedisGlobal`/`chaveRedisDaLoja`), conferidos **antes** de ler a integração:
  - **Falhas por IP (global):** `conferirValor` antes; `registrarValor` só quando a resposta é 404 ou 401. O provedor legítimo não falha, então não é barrado mesmo com todas as lojas vindo dos mesmos IPs do Asaas; quem varre UUIDs ou assina errado é. Teto inicial: 30 falhas em 15 min.
  - **Total por loja e IP** (chave da loja): teto alto (ex.: 600 em 15 min) contra inundação de uma loja real. Lembrar no comentário: o Asaas interrompe a fila depois de 15 falhas seguidas, então o teto é generoso.
  - Passou do teto: 429 sem ler o banco. Métodos novos e nomeados (ex.: `antesDoWebhook`, `falhaDeWebhook`) para não espalhar números.
- Atualizar 0008: M2 resolvido (risco aceito vira decisão).

### 3. Contrato e teto do teste de conexão
- `packages/contratos/src/integracoes/integracoes.ts`: `erroCodigo` como `z.string().regex(/^[a-z0-9_]{1,64}$/).nullable()` (o consumidor já normaliza; conferir `teste-conexao.consumidor.ts`). Tela do painel continua mostrando código desconhecido como genérico.
- `IntegracoesService.testar`: teto por loja e provedor (`daLoja(tenantId).porValor('integracao-teste', provedor, 10)`) antes da transação; 429 com a mensagem existente. Painel: tratar 429 com texto em `apps/painel/src/lib/textos.ts` (só se a tela não tratar ainda).

### Fora da 3a (fica para a 3b, registrar no plano da etapa)
Fábrica e adaptador Asaas (`provedor: 'asaas'` no contrato e no CHECK por migração; credencial = chave de API, dica com o fim; ambientes `https://api-sandbox.asaas.com/v3` e produção a confirmar), cliente buscado por CPF antes de criar (a API permite duplicados) com notificações do Asaas desligadas, cobrança `billingType: PIX` com `externalReference` = chave de idempotência e busca por ela antes de criar (o Asaas não tem cabeçalho de idempotência), `GET /payments/{id}/pixQrCode` (`payload` validado como BR Code), status mapeados (`RECEIVED`/`CONFIRMED` → pago; `REFUNDED`… → estornado), teste de conexão + criação automática do webhook (`POST /v3/webhooks` com `authToken` gerado por nós, guardado cifrado; precisa de `API_URL_PUBLICA`), validação pelo cabeçalho `asaas-access-token` em tempo constante (cabeçalho no `redact`), servidor falso do Asaas nos testes e teste manual no sandbox. `docs/integracoes/asaas.md`.

## Arquivos principais
- `packages/contratos/src/integracoes/integracoes.ts` (+ spec)
- `apps/api/src/modules/pagamentos/provedor-pagamento.ts`, `cobranca-pedido.consumidor.ts`, `provedor-pagamento-falso.ts`, `webhooks-pagamento.controller.ts`, `webhooks-pagamento.service.ts`
- `apps/api/src/infra/auth/limites.service.ts`, `apps/api/src/infra/logs/logger.ts`
- `apps/api/src/modules/integracoes/integracoes.service.ts`
- `apps/painel/src/lib/textos.ts` / `integracoes.ts` (só se faltar o 429)
- Sem migração nova.

## Testes
- Unitários: schema de `erroCodigo` (aceita `credenciais_ilegiveis`, recusa espaço/maiúscula/66 caracteres); tetos novos do `LimitesService` (conta só falha; por loja e IP).
- e2e (`apps/api/test/pagamentos/`, `test/integracoes/`): cobrança recebe o cliente do pedido (falso espião ou leitura); webhook: N falhas do mesmo IP → 429 sem consulta ao banco; webhook válido não conta falha; provedor fora do contrato → 404; teste de conexão 11ª vez → 429; fluxo atual (Pix falso, webhook, expiração, pagamento tardio) continua passando; **isolamento**: teto de uma loja não afeta a outra.

## Verificação
1. Skill `docker-subir-etapa` (Postgres e Redis; sem MinIO/Typesense).
2. `pnpm turbo run lint typecheck test build --filter=...[origin/main]` e `pnpm format:check`.
3. `pnpm --filter @ecommerce/api test:e2e` (com `REDIS_URL`; suíte inteira, inclui isolamento).
4. Réplicas (`--scale api=2 --scale worker=2 --scale loja=2`) e fumaças da API e da loja (pedido → Pix simulado → "Pagamento confirmado"), já que a rota do webhook mudou.
5. `seguranca-revisor` antes do commit. Commit: "Pagamentos (5, fatia 3a): webhook protegido e cliente na cobrança". Depois, skill `docker-parar-tudo`.

## Docs
- Copiar este plano para `docs/planos/etapa-5-fatia-3a-preparacao-asaas.md`; atualizar a divisão em `etapa-5-pagamentos-frete-fiscal.md` (3a/3b, decisões do usuário: webhook automático, sandbox disponível).
- `docs/decisoes/0008-integracoes-pagamentos.md`: rota genérica do webhook, tetos (M2 resolvido), `erroCodigo` no contrato, teto do teste; tirar das pendências o que foi feito.
