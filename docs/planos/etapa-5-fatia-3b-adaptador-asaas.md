# Etapa 5, fatia 3b: adaptador Asaas (Pix), sem webhook

## Context
A fatia 3a (commit 4c167c2) deixou tudo pronto para o primeiro gateway real: o cliente vai na cobrança, a rota genérica do webhook tem tetos no Redis e `erroCodigo` está no contrato. Falta o Asaas em si. Decidido com o usuário em 17/12/2026: **dividir o Asaas em 3b e 3c**.
- **3b (esta):** contrato, migração, cliente HTTP, adaptador (teste de conexão, cobrança Pix, consulta), servidor falso do Asaas, entrada no painel e docs. A confirmação vem só pela consulta que a expiração já faz antes de expirar (`ExpiracaoPedidosService.expirarPedido`). O webhook do Asaas responde 401.
- **3c (próxima):** webhook criado automaticamente na conta do lojista, validação do `asaas-access-token`, IPs oficiais fora do balde global de falhas (A1 da 0008), cache negativo de "loja sem integração", teste manual do webhook com túnel. **O Asaas não é ativado em produção antes da 3c.**
- `API_URL_PUBLICA` (3c): obrigatória em produção e opcional fora dela. Sem ela, o teste de conexão confere a chave e não cria o webhook. Para testar o webhook de verdade, usa-se um túnel (ex.: cloudflared).

Documentação oficial do Asaas conferida em 17/12/2026 (docs.asaas.com):
- **Autenticação e ambientes:** cabeçalho `access_token`. Sandbox em `https://api-sandbox.asaas.com/v3`; a URL de produção ainda precisa ser confirmada na doc. Chave inválida: 401 com `invalid_access_token`.
- **Clientes:** `GET /v3/customers?cpfCnpj=`. Criar exige `name` e `cpfCnpj`, e `notificationDisabled: true` desliga as notificações. A API aceita duplicados.
- **Cobranças:** `POST /v3/payments` com `customer`, `billingType: PIX`, `value` em reais (decimal) e `dueDate` (data, sem hora). Não há cabeçalho de idempotência, mas dá para buscar por `externalReference` com `GET /v3/payments?externalReference=`.
- **QR Pix:** `GET /v3/payments/{id}/pixQrCode` devolve `payload` e `expirationDate`.
- **Status:** `PENDING`, `RECEIVED`, `CONFIRMED`, `OVERDUE`, `REFUNDED`, `REFUND_*`, `CHARGEBACK_*`, `AWAITING_RISK_ANALYSIS` etc. Uma cobrança apagada vem com `deleted: true`.
- **Webhook (3c):** `authToken` de 32 a 255 caracteres, sem espaço nem sequência simples. Cada conta tem até 10 webhooks. O token não volta na listagem (só `hasAuthToken`). IPs de produção: 52.67.12.206, 18.230.8.159, 54.94.136.112 e 54.94.183.101; o sandbox pode usar outros.
- **Ainda sem resposta na doc:** limite de requisições e prefixos de chave por ambiente.

## O que entra na 3b

### 1. Contrato (`packages/contratos/src/integracoes/integracoes.ts` + spec)
- `provedorPagamentoSchema = z.enum(['falso', 'asaas'])`.
- `conectarIntegracaoSchema`: novo ramo com `provedor: 'asaas'`, `ambiente: 'sandbox' | 'producao'` (obrigatório) e `credenciais: strictObject({ chaveApi })`. A `chaveApi` tem de 30 a 300 caracteres, sem espaço, e passa por trim. O cliente nunca manda o token do webhook (o `strictObject` recusa).
- Atualizar os comentários ("só o falso até o Asaas").

### 2. Migração `0020_integracoes_asaas`
- `integracoes_loja_provedor_valido`: `provedor in ('falso','asaas')`, no schema Drizzle (`infra/banco/schema/integracoes.ts`) e via `db:generate`. `pagamentos` e `webhooks_recebidos` não têm CHECK de provedor (conferido).

### 3. Conectar (`modules/integracoes/integracoes.service.ts`)
- Para o Asaas, guarda cifrado `{ chaveApi, tokenWebhook }`. O `tokenWebhook` é `randomBytes(32).toString('base64url')` (43 caracteres) e já nasce na 3b (só é usado na 3c), para que as lojas conectadas agora não precisem reconectar. Cada `PUT` gera um token novo.
- A dica vem de `dicaDaCredencial(chaveApi)` (já existe em `credenciais.ts`). Hoje está fixa em `null`: passa a ser calculada pelo provedor (ex.: método opcional `dica(credenciais)` na fábrica).
- Logger (`infra/logs/logger.ts`): `chaveApi` e `tokenWebhook` entram em `CAMPOS_CREDENCIAIS`, e `req.headers["asaas-access-token"]` entra no `redact` desde já.

### 4. Configuração (`config/configuracao.ts`, `.env.example`, compose)
- `ASAAS_URL_SANDBOX` (padrão `https://api-sandbox.asaas.com/v3`) e `ASAAS_URL_PRODUCAO` (padrão: a URL oficial confirmada na doc). Os testes apontam as duas para o servidor falso. Em produção, as duas precisam ser https.
- `ASAAS_TIMEOUT_MS` (padrão 10000).

### 5. Cliente HTTP (`modules/pagamentos/asaas/cliente-asaas.ts`)
- `fetch` com `AbortSignal.timeout`, cabeçalhos `access_token`, `User-Agent: <produto>/<APP_VERSION>` e `Content-Type`. Respostas validadas com Zod (só os campos usados).
- **Erros normalizados** (pendência B2 da 0008): todo erro vira `ErroProvedorPagamento` **sem `cause`** e sem corpo, URL com query (que tem CPF) ou mensagem do provedor.
  - 401/403: `credenciais_invalidas` (não repetível).
  - 429: `limite_provedor` (repetível).
  - 5xx, timeout ou falha de rede: `provedor_indisponivel` (repetível).
  - 400/422: `requisicao_recusada` (não repetível), registrando no log só o `errors[].code` do Asaas se ele casar com `^[a-z0-9_]{1,64}$`.
  - Resposta fora do schema: `resposta_invalida`.
- No log, só método, caminho sem query, status e código.

### 6. Adaptador e fábrica (`modules/pagamentos/asaas/`)
- `FabricaPagamentoAsaas`: `nome = 'asaas'`, `semCredenciais = false`, sempre disponível. `montar(integracao)` valida as credenciais com Zod (inválidas: tratar como ilegíveis) e escolhe a URL pelo `ambiente`. Registrada em `FABRICAS_PAGAMENTO` (`pagamentos.module.ts`, API e worker).
- `ProvedorPagamentoAsaas` (uma instância por integração, com a loja e as credenciais dela):
  - `testarConexao()`: `GET /v3/webhooks?limit=1`, leve e já autenticado. Na 3c, essa mesma etapa passa a criar ou atualizar o webhook.
  - `criarCobranca(dados)`, idempotente:
    1. `GET /payments?externalReference=<chave>`. Se existe e não está apagada, reaproveita.
    2. Senão, cliente: `GET /customers?cpfCnpj=` (o primeiro não apagado) ou `POST /customers` com `name`, `cpfCnpj`, `email` e `notificationDisabled: true`.
    3. `POST /payments` com `billingType: 'PIX'`, `value` (centavos ÷ 100, ver abaixo), `dueDate` = data de `expiraEm` em `America/Sao_Paulo`, `externalReference` = chave e `description` curta, sem dado pessoal.
    4. `GET /payments/{id}/pixQrCode`: o `payload` precisa passar em `validarBrCode` (`br-code.ts`); se não passar, `resposta_invalida` repetível.
    - Devolve `{ idExterno, status, pixCopiaCola }`.
  - **Valores:** converter centavos e reais com função pura e testada (`centavosParaReais` e `reaisParaCentavos` com `Math.round`, recusando valores não finitos).
  - `consultarCobranca(id)`: `GET /payments/{id}` (404 dá null). O `tenantId` é o da integração (a conta é do lojista, e as credenciais são dele), mas só se o `externalReference` for uma chave de cobrança válida (UUID). Senão, null.
  - **Mapa de status:** `RECEIVED`, `CONFIRMED` e `RECEIVED_IN_CASH` viram `pago`. `REFUNDED` e `CHARGEBACK_*` viram `estornado`. `deleted: true` vira `cancelado`. O resto (`PENDING`, `OVERDUE`, `AWAITING_RISK_ANALYSIS`, `REFUND_REQUESTED`/`REFUND_IN_PROGRESS`) fica `pendente`. Registrar em `docs/integracoes/asaas.md`: `CONFIRMED` de conta pessoa física pode ser um bloqueio cautelar de até 72 h (dúvida para a conciliação).
  - `validarWebhook`: devolve sempre `null` na 3b (401). Comentário apontando a 3c.
  - `estornar`: lança `ErroProvedorPagamento('nao_suportado', …, false)`, como no plano da interface (sem uso).
- Conferir que `CobrancaPedidoConsumidor` trata `ErroProvedorPagamento` com `repetivel` (não repetível: `UnrecoverableError`) e que o `failedReason` só leva a mensagem normalizada.

### 7. Painel (`apps/painel/src/lib/integracoes.ts`)
- `CREDENCIAIS_PROVEDOR.asaas`: nome "Asaas", descrição curta, `ambientes: ['sandbox', 'producao']` e o campo `chaveApi` com rótulo "Chave de API" e dica de onde gerá-la no Asaas. O `Record<ProvedorPagamentoNome, …>` obriga a entrada; a tela já é genérica (ambiente e campos `password`). Só ajustar os textos de erro em `textos.ts` para `credenciais_invalidas`, `limite_provedor`, `provedor_indisponivel` e `requisicao_recusada`, se ainda faltarem.

## Fora da 3b (3c, registrar no plano da etapa e na 0008)
- Webhook automático no `testarConexao`: lista, acha pelo URL e cria ou atualiza (`PUT`) com o `tokenWebhook`, `interrupted: false` e só os eventos necessários (`PAYMENT_RECEIVED`, `PAYMENT_CONFIRMED`, `PAYMENT_REFUNDED`, `PAYMENT_DELETED`, `PAYMENT_CHARGEBACK_REQUESTED`), com `sendType: SEQUENTIALLY`.
- `validarWebhook` com o token em tempo constante e o corpo `{ id: evt_…, event, payment.id }`.
- `IPS_WEBHOOK_ASAAS` fora do balde global, com teto por loja só de falhas, e cache negativo.
- `API_URL_PUBLICA` e o túnel para o teste manual.
- Disjuntor (não existe no projeto): avaliar com o teste de carga. Na 3b, timeout e repetição com espera crescente ficam com o BullMQ.

## Arquivos principais
- `packages/contratos/src/integracoes/integracoes.ts` (+ spec)
- `apps/api/drizzle/0020_*.sql`, `apps/api/src/infra/banco/schema/integracoes.ts`
- `apps/api/src/modules/pagamentos/asaas/{cliente-asaas,provedor-pagamento-asaas,fabrica-pagamento-asaas,status-asaas,valores}.ts` (+ testes)
- `apps/api/src/modules/pagamentos/pagamentos.module.ts` (registro da fábrica) e `fabricas-pagamento.ts` (dica por provedor)
- `apps/api/src/modules/integracoes/integracoes.service.ts`, `apps/api/src/infra/logs/logger.ts`, `apps/api/src/config/configuracao.ts`, `apps/api/.env.example`, `infra/docker-compose.apps.yml`
- `apps/painel/src/lib/integracoes.ts` (e `textos.ts` se faltar)
- `apps/api/test/apoio/asaas-falso.ts` (servidor falso)
- Testes hoje com o Asaas indisponível, que passam a contar com ele: `resolvedor-provedor-pagamento.spec.ts:116` e `integracoes.spec.ts:27`.

## Testes
- **Servidor falso do Asaas** (`test/apoio/asaas-falso.ts`): `node:http` na porta 0, estado em memória (clientes, cobranças, QR válido gerado com `crc16Ccitt`), confere o `access_token`, guarda as requisições e tem alavancas para 401, 429, 500, atraso maior que o timeout, QR inválido e cobrança apagada.
- **Unitários:**
  - Mapa de status e conversão de valores (ex.: 129,90 ↔ 12990; 0,1 + 0,2).
  - `dueDate` no fuso de São Paulo (perto da meia-noite UTC).
  - Normalização de erros: nenhum CPF, e-mail ou nome na mensagem nem no `cause`.
  - Schema `chaveApi` e o ramo `asaas` do contrato.
- **e2e (`test/pagamentos/`, `test/integracoes/`) com o servidor falso:**
  - Conectar o Asaas guarda a dica `…xxxx`, e o GET não devolve a chave nem o token.
  - Teste de conexão `ok`, e `falhou` com `credenciais_invalidas`.
  - Ativar, fazer checkout e cobrar: Pix com `payload` válido e cliente criado com `notificationDisabled`.
  - Repetir o job da cobrança não cria segunda cobrança nem segundo cliente (busca por `externalReference` e por CPF).
  - Timeout e 500: a fila repete. 401: fila de problemas. CPF ausente do `failedReason` e do log.
  - Expiração consulta o Asaas: pago confirma o pedido, apagada expira.
  - Webhook `/asaas/:loja` responde 401.
  - **Isolamento:** as credenciais da Aurora não montam o adaptador na Brisa, e a cobrança da Brisa usa a chave da Brisa (o servidor falso confere a chave por requisição).
- O fluxo do falso continua passando (suíte inteira).

## Verificação
1. Skill `docker-subir-etapa` (Postgres e Redis).
2. `pnpm --filter @ecommerce/api db:generate` e `db:migrate`; depois `pnpm turbo run lint typecheck test build --filter=...[origin/main]` e `pnpm format:check`.
3. `pnpm --filter @ecommerce/api test:e2e` com `REDIS_URL` (suíte inteira).
4. Réplicas (`--scale api=2 --scale worker=2 --scale loja=2`) e as fumaças da API e da loja (o falso continua sendo o padrão da semente).
5. **Manual opcional no sandbox:** chave só em `apps/api/.env` local, nunca no repositório. Conectar pelo painel, testar e ativar. Fazer um pedido pela loja, ver o QR, pagar pelo painel do sandbox e esperar a expiração confirmar.
6. `seguranca-revisor` antes do commit. Commit "Pagamentos (5, fatia 3b): adaptador Asaas (Pix)" em `gleidson`, sem push. Depois, skill `docker-parar-tudo`.

## Docs
- Copiar este plano para `docs/planos/etapa-5-fatia-3b-adaptador-asaas.md`. Em `etapa-5-pagamentos-frete-fiscal.md`, registrar a divisão 3b/3c e as decisões (túnel opcional, `API_URL_PUBLICA` obrigatória só em produção, Asaas fora de produção até a 3c).
- `docs/integracoes/asaas.md`: como conectar, endpoints usados, mapa de status, erros, limites desconhecidos, IPs e pendências.
- `docs/decisoes/0008-integracoes-pagamentos.md`:
  - Nova seção "Adaptador Asaas (3b)".
  - Pendências atualizadas: B2 resolvida; A1, B1 e B3 vão para a 3c.
  - **Consertar o texto duplicado:** a linha 45 cortou a tabela da 3a e repetiu o documento inteiro até a linha 82 (um `$` do regex virou substituição). Reescrever a linha do `erroCodigo` e apagar a cópia.
