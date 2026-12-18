# Etapa 5, fatia 3c: webhook do Asaas

## Context
A 3b (commit 2b3ab96) entregou o adaptador Asaas sem webhook: o pagamento só é confirmado na consulta que a expiração faz, e `/webhooks/pagamentos/asaas/:loja` responde 401. A 3c fecha o Asaas: a API cria o webhook na conta do lojista, valida o `asaas-access-token` e tira os IPs oficiais do Asaas do balde global de falhas (A1 da 0008). Com isso, o Asaas pode ir para produção.

Decidido com o usuário em 17/12/2026:
- **Remover `PERMITIR_ASAAS_EM_PRODUCAO`** ao fim da 3c: o Asaas vale em produção como qualquer provedor. A regra de "sandbox só onde os falsos valem" continua.
- **Sem e-mail** no webhook criado. O "Testar" do painel reativa a fila (`interrupted: false`). Se a doc exigir o campo, registrar a dúvida em `docs/integracoes/asaas.md`.
- Já decidido antes: `API_URL_PUBLICA` obrigatória só em produção (fora dela, sem a variável, o teste confere a chave e não cria o webhook); túnel (cloudflared) só para o teste manual.

Conferir na doc do Asaas antes de codificar (docs.asaas.com): campos de `POST/PUT /v3/webhooks` (`name`, `url`, `email`, `enabled`, `interrupted`, `apiVersion`, `authToken`, `sendType`, `events`), quais são obrigatórios, e o formato do corpo do evento (`id: evt_…`, `event`, `payment`).

## O que entra

### 1. Configuração (`config/configuracao.ts`, `.env.example`, `infra/docker-compose.apps.yml`)
- `API_URL_PUBLICA` (opcional, URL sem barra no fim). Em produção: obrigatória e https, salvo onde os adaptadores falsos valem (compose local, que usa `http://api.localhost:8080`). Entra na API e no worker (o worker cria o webhook).
- `IPS_WEBHOOK_ASAAS`: lista separada por vírgula (reusar `listaSeparadaPorVirgula`), cada item um IP válido. Padrão: os 4 IPs de produção da doc (52.67.12.206, 18.230.8.159, 54.94.136.112, 54.94.183.101).
- Remover `PERMITIR_ASAAS_EM_PRODUCAO` (schema, `.env.example`, compose, `FabricaPagamentoAsaas.disponivel` passa a `true`, testes da fábrica e docs).

### 2. Webhook criado no teste de conexão (`asaas/provedor-pagamento-asaas.ts`, `cliente-asaas.ts`)
- `ClienteAsaas` ganha `put` (mesmo tratamento de erros do `post`).
- `ProvedorPagamentoAsaas` recebe `urlWebhook: string | null` (= `${API_URL_PUBLICA}/webhooks/pagamentos/asaas/${tenantId}`) e `tokenWebhook`, montados na fábrica.
- `testarConexao()`:
  - Sem `urlWebhook`: como hoje (`GET /webhooks?limit=1`).
  - Com: `GET /webhooks?limit=100`, acha o de `url` igual. Achou: `PUT /webhooks/{id}`. Não achou: se já há 10, `ErroProvedorPagamento('webhooks_esgotados', …, false)`; senão `POST /webhooks`.
  - Corpo: `name` fixo ("Loja virtual: pagamentos"), `url`, `enabled: true`, `interrupted: false`, `authToken` = `tokenWebhook`, `sendType: 'SEQUENTIALLY'`, `events`: `PAYMENT_RECEIVED`, `PAYMENT_CONFIRMED`, `PAYMENT_REFUNDED`, `PAYMENT_DELETED`, `PAYMENT_CHARGEBACK_REQUESTED`. `apiVersion` se a doc pedir.
  - Sempre `PUT` quando existe: cada conexão (`PUT` do painel) gera token novo, e o teste o leva ao Asaas e destrava uma fila pausada.

### 3. `validarWebhook` (Asaas)
- Cabeçalho `asaas-access-token` string; comparação em tempo constante de `sha256(recebido)` com `sha256(tokenWebhook)` (`timingSafeEqual`, sem vazar o tamanho).
- Corpo JSON validado com Zod: `id` = `^evt_[A-Za-z0-9_-]{1,100}$`, `event` string curta, `payment.id` no formato `idAsaas`. Qualquer evento com `payment.id` é aceito: nada é confiado sem a consulta.
- Devolve `{ eventoExternoId: id, idExterno: payment.id }`. O resto do fluxo (gravar em `webhooks_recebidos`, `pagamento.notificado`, `ConfirmacaoPagamentoService` consulta o Asaas e confere a chave) já existe e não muda.
- Duas lojas na mesma conta do Asaas: cada uma tem o próprio webhook (URL com a loja) e recebe os eventos da conta toda; a confirmação já recusa cobrança de outra loja pela `chaveIdempotencia` (B1 da 3b). Registrar no doc.

### 4. Tetos do webhook com os IPs do provedor (A1; `infra/auth/limites.service.ts`, `webhooks-pagamento.service.ts`)
- `FabricaProvedorPagamento` ganha `ipsWebhook?: ReadonlySet<string>` (Asaas: de `IPS_WEBHOOK_ASAAS`). O serviço do webhook confere se o IP (já normalizado) é do provedor do caminho.
- `antesDoWebhook(tenantId, ip, { ipDoProvedor })` e `webhookAceito(tenantId, ip, { ipDoProvedor })`:
  - IP do provedor: fora do balde global de falhas e do teto total por loja; conta só falhas por loja (pessimista, como o global: soma antes, desconta no 200) com teto próprio (100 em 15 min).
  - Demais IPs: como hoje.
- Risco aceito (registrar na 0008): uma conta do Asaas (identificada, com CPF/CNPJ) ainda pode mirar uma loja real com token errado e encher o teto de falhas dela; só barra aquela loja, não as outras. Depende de `TRUST_PROXY` correto (como todos os tetos).

### 5. Cache negativo de "loja sem integração" (B1 da 0008)
- Classe pequena com o Redis (ex.: `integracoes/ausencia-integracao.ts`): chave `chaveRedisDaLoja(tenant, 'integracao-ausente', provedor)`, TTL 5 min.
- `WebhooksPagamentoService.receber`: depois dos tetos, se a chave existe, 404 sem banco. Se `daLoja` devolve null ou a FK falha (loja inexistente), grava a chave.
- Invalidada em `IntegracoesService.conectar` (depois do commit) e no `TesteConexaoConsumidor` quando o teste dá `ok` (cobre a corrida de um webhook que leu antes do commit).

### 6. Painel (`apps/painel/src/lib/textos.ts`)
- Texto para `webhooks_esgotados` ("Sua conta do Asaas já tem 10 webhooks. Apague um no Asaas e teste de novo."). Sem tela nova.

## Arquivos principais
- `apps/api/src/config/configuracao.ts`, `apps/api/.env.example`, `infra/docker-compose.apps.yml`
- `apps/api/src/modules/pagamentos/asaas/{cliente-asaas,provedor-pagamento-asaas,fabrica-pagamento-asaas}.ts` (+ testes em `asaas/tests/`)
- `apps/api/src/modules/pagamentos/fabricas-pagamento.ts` (`ipsWebhook`), `webhooks-pagamento.service.ts`
- `apps/api/src/infra/auth/limites.service.ts` (+ `tests/limites.service.spec.ts`)
- `apps/api/src/modules/integracoes/{integracoes.service,teste-conexao.consumidor}.ts` e a nova classe do cache
- `apps/api/test/apoio/asaas-falso.ts` (webhooks: `GET` com `url`, `POST`, `PUT /webhooks/{id}`, guardando `authToken` e eventos; helper que monta o corpo de um evento no formato do Asaas)
- `apps/painel/src/lib/textos.ts`

## Testes
- **Unitários:**
  - `validarWebhook`: token certo, errado, de outro tamanho, ausente, em array; corpo malformado, `id` sem `evt_`, `payment.id` inválido.
  - `testarConexao`: sem URL (só lista), cria, atualiza o existente (token novo), 10 webhooks sem o nosso (`webhooks_esgotados`), erros normalizados.
  - Fábrica: monta a URL do webhook com a loja; disponível em produção sem a variável removida.
  - `LimitesService`: IP do provedor não conta no balde global nem no total da loja; falhas dele contam só na loja; outra loja não é afetada.
  - Configuração: `API_URL_PUBLICA` obrigatória e https em produção; `IPS_WEBHOOK_ASAAS` recusa item inválido.
- **e2e (`test/pagamentos/asaas.e2e.spec.ts`, com `API_URL_PUBLICA` de teste):**
  - Testar a conexão cria o webhook no falso com a URL da loja, o token guardado e os 5 eventos; testar de novo depois de reconectar atualiza o token (não cria outro).
  - Pedido Pix, `mudarStatus` para `RECEIVED` e webhook com o token registrado: 200, `pagamento.notificado` gravado e o pedido confirmado. Repetido: 200 sem segundo registro.
  - Token errado: 401. Loja sem integração: 404, e a segunda vez não vai ao banco (cache); conectar limpa o cache.
  - Evento de cobrança de outra loja na mesma conta: aceito, mas não confirma nada.
  - Falhas vindas de um IP de `IPS_WEBHOOK_ASAAS` não barram webhooks de outra loja.
  - **Isolamento:** o token da Aurora não passa no webhook da Brisa.
- Ajustar `confirmacao.e2e.spec.ts` (chamadas de `antesDoWebhook`/`webhookAceito`) à nova assinatura. Suíte inteira passando (o fluxo do falso continua).

## Verificação
1. Skill `docker-subir-etapa` (Postgres e Redis).
2. `pnpm turbo run lint typecheck test build --filter=...[origin/main]` e `pnpm format:check`.
3. `pnpm --filter @ecommerce/api test:e2e` com `REDIS_URL` (suíte inteira).
4. Réplicas (`--scale api=2 --scale worker=2 --scale loja=2`, com `API_URL_PUBLICA` no compose) e as fumaças da API e da loja.
5. **Manual opcional no sandbox:** túnel (cloudflared) para a API local, `API_URL_PUBLICA` = endereço do túnel e a chave só em `apps/api/.env`. Conectar, testar (conferir o webhook no painel do sandbox), ativar, fazer um pedido Pix, pagar no sandbox e ver o pedido confirmado sem esperar a expiração.
6. `seguranca-revisor` antes do commit. Commit "Pagamentos (5, fatia 3c): webhook do Asaas" em `gleidson`, sem push. Depois, skill `docker-parar-tudo`.

## Docs
- Copiar este plano para `docs/planos/etapa-5-fatia-3c-webhook-asaas.md`; em `etapa-5-pagamentos-frete-fiscal.md`, marcar a 3c como feita e registrar as duas decisões (trava removida, sem e-mail).
- `docs/integracoes/asaas.md`: tirar o aviso "sem webhook", documentar o webhook (campos, eventos, token, `API_URL_PUBLICA`, `IPS_WEBHOOK_ASAAS`, limite de 10, contas compartilhadas, teste com túnel), remover `PERMITIR_ASAAS_EM_PRODUCAO`.
- `docs/decisoes/0008-integracoes-pagamentos.md`: seção "Webhook do Asaas (3c)"; pendências A1, B1 e B3 resolvidas (com o risco residual aceito); linha "Produção" da 3b atualizada.

## Ajustes na implementação (18/12/2026)
- A doc do Asaas mostra `&` no id do evento (`evt_…&368604920`): o formato aceito é `^evt_[A-Za-z0-9_&-]{1,150}$`.
- A referência do `POST /v3/webhooks` lista `email` como obrigatório: mantida a decisão de não mandar, com a dúvida em `docs/integracoes/asaas.md` (conferir no sandbox).
- Cache negativo marcado só quando a loja não tem a integração (`ResolvedorProvedorPagamento.resolver`); provedor indisponível no ambiente ou credencial ilegível dão 404 sem marca.
- Revisão de segurança: teto alto de falhas por provedor em todas as lojas (5000 em 15 min), provedor na chave do teto por loja e motivo da recusa (`token` ou `corpo`) no log.
