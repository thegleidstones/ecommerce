# Asaas (Pix e cartão pela fatura hospedada)

Adaptador de `ProvedorPagamento` para o Asaas (`apps/api/src/modules/pagamentos/asaas/`), feito na etapa 5, fatias 3b (adaptador), 3c (webhook) e 4a (cartão pela fatura hospedada). Decisões em `docs/decisoes/0008-integracoes-pagamentos.md` (seções "Adaptador Asaas", "Webhook do Asaas" e "Cartão pela fatura hospedada"). Documentação oficial conferida em 17/12/2026 em docs.asaas.com.

> **Situação:** Pix e cartão à vista pela fatura hospedada (4a), com webhook (3c). O cartão é digitado na página do Asaas (`invoiceUrl`): nenhum dado de cartão passa pela plataforma (escopo PCI SAQ-A). Vale em produção como qualquer provedor (o ambiente `sandbox` só onde os adaptadores falsos valem). A confirmação consulta sempre a cobrança no Asaas: chega pelo webhook e, se ele se perder, pela consulta que a expiração faz antes de expirar o pedido.

## Como conectar
1. No Asaas do lojista: Integrações > Chaves de API. A chave do sandbox (conta em sandbox.asaas.com) só vale no ambiente `sandbox`; a de produção, só em `producao`.
2. No painel, em Integrações > Asaas: escolher o ambiente e colar a chave (`PUT /painel/integracoes/pagamento/asaas` com `{ ambiente, credenciais: { chaveApi } }`). Só o dono.
3. Testar e ativar. O teste (no worker) confere a chave e cria ou atualiza o webhook da loja na conta do Asaas (ver "Webhook").
4. Formas de pagamento aceitas (padrão: só Pix): `PUT /painel/integracoes/pagamento/asaas/metodos` com `{ metodos: ["pix", "cartao"] }`. Só o dono; não exige novo teste. **A conta do Asaas precisa ter cartão de crédito liberado**: sem isso a criação da cobrança volta 400 (`requisicao_recusada`), o pagamento é cancelado e o pedido expira.

O que fica guardado (cifrado, contexto `integracao:<loja>:pagamento:asaas`): `{ chaveApi, tokenWebhook }`. O `tokenWebhook` é gerado pela API em todo `PUT` (32 bytes, base64url) e vai ao Asaas como `authToken` do webhook no teste seguinte. A resposta traz só a dica (`…` e os 4 últimos caracteres da chave). A chave e o token nunca aparecem em resposta, evento, auditoria ou log.

## Configuração (API e worker)
| Variável | Padrão | Uso |
|---|---|---|
| `ASAAS_URL_SANDBOX` | `https://api-sandbox.asaas.com/v3` | Integrações com `ambiente = sandbox`. |
| `ASAAS_URL_PRODUCAO` | `https://api.asaas.com/v3` | Integrações com `ambiente = producao`. |
| `ASAAS_TIMEOUT_MS` | `10000` | Tempo máximo de cada chamada (estourou: `provedor_indisponivel`, a fila repete). |
| `API_URL_PUBLICA` | (nenhum) | Endereço público da API, sem barra no fim. A URL do webhook é `<API_URL_PUBLICA>/webhooks/pagamentos/asaas/<loja>`. Obrigatória e https em produção (http só no compose local, onde os falsos valem). Fora de produção, sem ela o teste só confere a chave (`GET /webhooks?limit=1`) e não cria o webhook. |
| `ASAAS_HOSTS_FATURA` | `www.asaas.com,sandbox.asaas.com` | Hosts aceitos na `invoiceUrl` da cobrança com cartão. Fora deles, `resposta_invalida` (a fila repete): a loja nunca manda o comprador para outro endereço. **A conferir no sandbox** (o host das faturas de produção e do sandbox não está escrito na doc da API; os exemplos usam `www.asaas.com/i/...`). |
| `IPS_WEBHOOK_ASAAS` | IPs de produção da doc | IPs de onde o Asaas envia webhooks, separados por vírgula. As falhas vindas deles contam só no teto da loja, nunca no balde global (ver "Limites e IPs"). |

Em produção as duas URLs precisam ser https, e o ambiente `sandbox` só vale onde os adaptadores falsos valem (no sandbox qualquer um confirma uma cobrança sem dinheiro): o `PUT` responde 400 `ambiente_indisponivel`. Os testes apontam as duas URLs para o servidor falso.

## Endpoints usados
| Operação | Chamada | Observação |
|---|---|---|
| Teste de conexão | `GET /webhooks?limit=100`, depois `PUT /webhooks/{id}` ou `POST /webhooks` | Acha o webhook pela URL da loja e o atualiza; sem ele, cria (ou `webhooks_esgotados` se a conta já tem 10). Sem `API_URL_PUBLICA`: só `GET /webhooks?limit=1`. |
| Cobrança existente | `GET /payments?externalReference=<chave>` | Idempotência: o Asaas não tem cabeçalho próprio. A primeira não apagada com a mesma referência é reaproveitada. |
| Cliente | `GET /customers?cpfCnpj=<cpf>` e, se não houver, `POST /customers` | Só `name`, `cpfCnpj` e `notificationDisabled: true` (o Asaas não manda e-mail nem SMS ao comprador; sem notificações, o e-mail não vai). Reaproveita só cliente não apagado e com notificações desligadas (um criado à mão pelo lojista não). A API do Asaas aceita duplicados, por isso a busca antes. |
| Nova cobrança | `POST /payments` | `billingType: PIX` ou `CREDIT_CARD` (cartão, à vista, sem `installmentCount`), `value` em reais, `dueDate` = data do fim do Pix em `America/Sao_Paulo`, `externalReference` = chave de idempotência (UUID), `description` fixa sem dado pessoal. |
| Código Pix | `GET /payments/{id}/pixQrCode` | Só no Pix. O `payload` precisa ser um BR Code válido (`validarBrCode`). |
| Fatura do cartão | `invoiceUrl` da cobrança | Só no cartão: https, sem usuário nem porta, host em `ASAAS_HOSTS_FATURA`, até 500 caracteres. Mesma chave com outro `billingType`: `chave_reutilizada`. |
| Cancelamento | `DELETE /payments/{id}` | Só na expiração do cartão (o `dueDate` é só a data: sem cancelar, a fatura seguiria pagável até o fim do dia). Cancelada só com `deleted: true` na resposta. 404 ou 400 (paga, em análise de risco): consulta de novo; desconhecida, `inexistente` (o pagamento fica pendente para a reconsulta); paga, `ja_paga` (a expiração confirma); apagada ou estornada, `cancelada`; ainda pendente, `cancelamento_recusado` repetível. |
| Consulta | `GET /payments/{id}` | 404: desconhecida. Só conta como nossa se a `externalReference` for UUID, e a confirmação exige que seja a chave do pagamento. Lê também a lista `refunds` (só o status de cada estorno) para saber se há estorno em andamento. |
| Listagem (conciliação) | `GET /payments?dateCreated[ge]=<AAAA-MM-DD>&offset=<n>&limit=100` | Etapa 5, fatia 6a: cobranças criadas na janela (30 dias), dia no fuso de Brasília, em páginas pelo `hasMore`. Mesmo schema e mapeamento da consulta; sem referência UUID fica de fora. **A conferir no sandbox**: se as apagadas aparecem na listagem (vindo com `deleted: true`, contam como `cancelado` e são ignoradas) e se o filtro de data usa o fuso de Brasília. |
| Estorno | `POST /payments/{id}/refund` | Etapa 5, fatia 5a: só de pagamento divergente, pelo dono, ou do pedido pago que a loja cancelou (fatia 9a, dono ou gerente). Sem `value` (estorno total, conferido na doc em 18/12/2026: "se nenhum dos campos for informado, o estorno será integral") e com `description` fixa sem dado pessoal. **Sem chave de idempotência na API**: antes de pedir, consulta a cobrança; `REFUNDED` devolve `ja_estornado` (chargeback não: `nao_estornavel`); `REFUND_REQUESTED`, `REFUND_IN_PROGRESS` ou estorno não cancelado em `refunds` devolve `solicitado` sem pedir outro. Só estorna cobrança paga e com a chave do pagamento (`cobranca_inexistente` ou `nao_estornavel`, não repetíveis). 400 (Pix sem saldo na conta para devolver, prazo vencido): consulta de novo e, sem estorno, `estorno_recusado` não repetível. Timeout e 5xx: repetível, e a próxima tentativa consulta antes. |

Cabeçalhos: `access_token` (a chave), `User-Agent: ecommerce-plataforma/<APP_VERSION>`, `Content-Type: application/json`. Sem redirecionamento; corpo da resposta até 256 KB.

## Webhook
Criado ou atualizado em todo teste de conexão, com o corpo:

| Campo | Valor |
|---|---|
| `name` | `Loja virtual: pagamentos` |
| `url` | `<API_URL_PUBLICA>/webhooks/pagamentos/asaas/<loja>` |
| `enabled` / `interrupted` | `true` / `false` (o teste reativa uma fila que o Asaas pausou) |
| `authToken` | o `tokenWebhook` guardado (cada `PUT` do painel gera outro; o teste o leva ao Asaas) |
| `sendType` | `SEQUENTIALLY` |
| `events` | `PAYMENT_RECEIVED`, `PAYMENT_CONFIRMED`, `PAYMENT_REFUNDED`, `PAYMENT_DELETED`, `PAYMENT_CHARGEBACK_REQUESTED` |

Sem `email` nem `apiVersion`. **Dúvida aberta:** a referência do `POST /v3/webhooks` lista `email` como obrigatório (o `PUT` não tem o campo). Decidido com o usuário em 17/12/2026 não mandar e-mail (o Asaas avisaria a um endereço nosso sobre a conta do lojista). Se o Asaas recusar a criação sem ele (400, `requisicao_recusada` no teste), decidir entre o e-mail do lojista e um endereço da plataforma. Conferir no teste manual com o sandbox.

Recebimento (`POST /webhooks/pagamentos/asaas/<loja>`):
- Cabeçalho `asaas-access-token` comparado ao `tokenWebhook` da integração da loja do caminho em tempo constante (`timingSafeEqual` dos SHA-256, sem vazar o tamanho). Ausente, repetido ou errado: 401.
- Corpo validado: `id` (`evt_…`, letras, dígitos, `_`, `-` e `&`, até 150), `event` (maiúsculas e `_`) e `payment.id` (formato dos ids do Asaas). Fora disso: 401. Qualquer evento com `payment.id` é aceito: nada do corpo é confiado.
- Grava em `webhooks_recebidos` (deduplicado pelo `id` do evento: o Asaas entrega "pelo menos uma vez") e `pagamento.notificado` na mesma transação; o consumidor consulta a cobrança no Asaas e confere a chave antes de confirmar. Repetido também responde 200.
- **Contas compartilhadas:** duas lojas do mesmo lojista na mesma conta do Asaas têm cada uma o seu webhook (URL com a loja) e recebem os eventos da conta toda. A confirmação recusa a cobrança de outra loja pela chave de idempotência (`externalReference`): o evento é aceito e não confirma nada.

Teste manual com o sandbox (o Asaas não alcança `localhost`): suba um túnel para a API local (ex.: `cloudflared tunnel --url http://localhost:3000`), ponha o endereço dele em `API_URL_PUBLICA` e a chave do sandbox só no painel (nunca no repositório). Conectar, testar (conferir o webhook em Integrações > Webhooks no sandbox), ativar, fazer um pedido Pix, pagar no sandbox e ver o pedido confirmado sem esperar a expiração.

## Status
| Asaas | Normalizado |
|---|---|
| `RECEIVED`, `CONFIRMED`, `RECEIVED_IN_CASH` | `pago` |
| `REFUNDED` | `estornado` |
| `CHARGEBACK_*`, `AWAITING_CHARGEBACK_REVERSAL` | `contestado` (chargeback em qualquer fase; o desfecho sai da comparação com o estado guardado, fatia 6a: abre a contestação no pagamento; pago de novo é ganha, `REFUNDED` é perdida) |
| `deleted: true` (qualquer status) | `cancelado` |
| `PENDING`, `OVERDUE`, `AWAITING_RISK_ANALYSIS`, `REFUND_REQUESTED`, `REFUND_IN_PROGRESS` e qualquer outro | `pendente` |

Estorno em andamento (fatia 5a, `estornoEmAndamentoAsaas`): `REFUND_REQUESTED`, `REFUND_IN_PROGRESS`, ou algum item de `refunds` com status diferente de `CANCELLED` (PENDING, AWAITING_CRITICAL_ACTION_AUTHORIZATION, AWAITING_CUSTOMER_EXTERNAL_AUTHORIZATION, DONE). Sem o campo `refunds` na resposta (diferente de `null` ou lista vazia), fica desconhecido: o estorno segue com um aviso no log e a reconsulta não marca falha. Não muda o status normalizado. O estorno só conta como concluído com a cobrança `REFUNDED` (a doc avisa que a existência de `refunds` não quer dizer que o dinheiro voltou).

Limites do estorno (doc de 18/12/2026, página "Estornos"): cartão pode ser estornado em `CONFIRMED` ou `RECEIVED` (até 10 dias úteis para aparecer na fatura do comprador); Pix pode falhar com 400 se a conta não tiver saldo (as taxas não voltam). **Não documentados**: prazo máximo para estornar Pix, códigos de erro específicos do 400 e o status da cobrança logo depois do pedido em cada forma de pagamento: conferir no sandbox (teste manual). Eventos de webhook do estorno que a doc lista e ainda não assinamos: `PAYMENT_REFUND_IN_PROGRESS`, `PAYMENT_PARTIALLY_REFUNDED`, `PAYMENT_REFUND_DENIED` (o estorno recusado depois aparece pela reconsulta como `estorno_nao_confirmado`).

**Dúvida (jurídica e financeira, não decidida no código):** responsabilidade do chargeback perdido (quem arca, e se o pedido deve ser cancelado). Hoje o pagamento só fica `estornado` com a contestação `perdida` e o pedido continua `pago`.

**Dúvida para a conciliação:** em conta pessoa física, `CONFIRMED` pode ser um bloqueio cautelar de até 72 h antes de o dinheiro ficar disponível. Hoje é tratado como pago. Regra de negócio a confirmar com o jurídico e o financeiro.

## Erros
Todo erro vira `ErroProvedorPagamento` sem `cause`, sem corpo, sem a URL com consulta (que leva o CPF) e sem a descrição do Asaas (que ecoa dados enviados).

| Situação | Código | Repetível |
|---|---|---|
| 401 ou 403 | `credenciais_invalidas` | não |
| 429 | `limite_provedor` | sim |
| 5xx, timeout, falha de rede | `provedor_indisponivel` | sim |
| 400 ou 422 | `requisicao_recusada` | não |
| Resposta fora do formato, QR inválido | `resposta_invalida` | sim |
| Mesma chave com outro valor ou outra forma | `chave_reutilizada` | não |
| Fatura (`invoiceUrl`) ausente ou fora dos hosts | `resposta_invalida` | sim |
| `DELETE` recusado com a cobrança pendente | `cancelamento_recusado` | sim |

Não repetível na cobrança: o pagamento é cancelado e o evento aparece em "Problemas" no Master (`provedor_pagamento:<código>`). Repetível: a fila tenta de novo com espera crescente. No log: método, caminho sem consulta, status e o `errors[].code` do Asaas (só se for um identificador `^[a-z0-9_]{1,64}$`).

## Limites e IPs
- Limite de requisições e prefixos de chave por ambiente: sem resposta clara na doc até agora (página "Limites da API" não conferida). O 429 já é tratado.
- Webhook: o `authToken` tem de 32 a 255 caracteres, sem espaço; cada conta tem até 10 webhooks (`webhooks_esgotados` no teste, com texto no painel); o token não volta na listagem (só `hasAuthToken`). Depois de 15 falhas seguidas o Asaas interrompe a fila (o teste de conexão a reativa).
- IPs de produção: 52.67.12.206, 18.230.8.159, 54.94.136.112 e 54.94.183.101 (padrão de `IPS_WEBHOOK_ASAAS`). O sandbox pode usar outros, que a doc não lista: de lá, as falhas contam no balde global como qualquer IP.
- Tetos do webhook vindo desses IPs: fora do balde de falhas por IP e do total por loja e IP; contam só as falhas na loja (100 em 15 min) e as do Asaas em todas as lojas (5000 em 15 min), pessimistas (contam antes do banco, descontam no 200). Assim uma conta do Asaas com o token errado só barra a loja que mira. **`TRUST_PROXY` tem de listar exatamente os proxies da frente** (as faixas do Cloudflare, se a API ficar atrás dele): frouxo, um IP do Asaas forjado no `X-Forwarded-For` escapa do balde por IP; sem as faixas, a exceção nunca vale.
- Loja sem integração com o Asaas (ou inexistente): 404, e a ausência fica 5 min no Redis (`tenant:<loja>:integracao-ausente:asaas`); os 404 seguintes não vão ao banco. Conectar e um teste `ok` apagam a marca. Integração existente com credencial ilegível dá 404 sem marca.
- Webhook recusado: o log leva só o motivo (`token` ou `corpo`, com os nomes dos campos fora do formato).

## Testes
- Servidor falso: `apps/api/test/apoio/asaas-falso.ts` (`node:http` na porta 0, uma conta por chave, webhooks com o `authToken` guardado e até 10 por conta, cobranças Pix e cartão com `invoiceUrl`, `DELETE` que recusa a paga ou em análise, `POST /payments/{id}/refund` que deixa a cobrança em `REFUND_REQUESTED` com estorno `PENDING` (`concluirEstorno` termina; alavancas para recusar com 400 e para perder a resposta depois de aceito), alavancas de falha, atraso, QR inválido, cobrança apagada, host da fatura, remoção recusada e pagamento no meio da remoção; da fatia 6a, listagem paginada por `dateCreated[ge]` com `hasMore`, cobrança posta direto na conta e chargeback (`contestar`); `eventoWebhook` monta o corpo de um evento).
- Unitários: `apps/api/src/modules/pagamentos/asaas/tests/`.
- e2e: `apps/api/test/pagamentos/asaas.e2e.spec.ts`.
- Manual opcional no sandbox: ver "Webhook" (túnel). Sem túnel, conectar, testar e ativar; fazer um pedido Pix pela loja, ver o QR, pagar pelo painel do sandbox e esperar a expiração confirmar o pedido. Cartão: aceitar `cartao` na integração, fazer o pedido, abrir a `invoiceUrl` e pagar com o cartão de teste do Asaas; conferir também o host da fatura (`ASAAS_HOSTS_FATURA`).

## Pendências
- E-mail do webhook: confirmar no sandbox se o Asaas cria o webhook sem `email` (ver "Webhook").
- IPs do sandbox: a doc não os lista; se o teste manual mostrar falhas barradas pelo balde global, acrescentá-los a `IPS_WEBHOOK_ASAAS` só onde o sandbox vale.
- ~~Conciliação~~: feita na fatia 6a (sobra Pix de pedido expirado há mais de 2 h, duplicata pendente, chargeback e estorno feito à mão no Asaas). Ficam: duplicata paga e pago com pagamento cancelado só no log; assinar `PAYMENT_CHARGEBACK_DISPUTE` e `PAYMENT_AWAITING_CHARGEBACK_REVERSAL` (exige refazer o webhook das contas); conferir a listagem no sandbox.
- Cartão: parcelamento (`installmentCount`), checkout transparente (descartado por ora: o Asaas não tokeniza no navegador e a doc recomenda SAQ-D) e `callback.successUrl` da fatura (volta à loja depois de pagar). A doc exige que o domínio do `successUrl` esteja cadastrado na conta do lojista (Minha Conta > Informações): dúvida sobre como fazer isso com o subdomínio de cada loja; sem o callback, o comprador volta à página do pedido pela aba que ficou aberta (a 4b abre a fatura em nova aba).
- Cartão em análise de risco (`AWAITING_RISK_ANALYSIS`): o Asaas recusa o `DELETE`; a expiração repete até 1 h depois do prazo e então expira sem cancelar. Se o cartão for aprovado depois, o pagamento tardio trata (nova reserva ou `sem_saldo`).
