# Asaas (pagamento Pix)

Adaptador de `ProvedorPagamento` para o Asaas (`apps/api/src/modules/pagamentos/asaas/`), feito na etapa 5, fatia 3b. Decisões em `docs/decisoes/0008-integracoes-pagamentos.md` (seção "Adaptador Asaas"). Documentação oficial conferida em 17/12/2026 em docs.asaas.com.

> **Situação:** só Pix, **sem webhook** (fatia 3c). A confirmação vem da consulta que a expiração faz antes de expirar o pedido. Não ativar o Asaas em lojas reais antes da 3c.

## Como conectar
1. No Asaas do lojista: Integrações > Chaves de API. A chave do sandbox (conta em sandbox.asaas.com) só vale no ambiente `sandbox`; a de produção, só em `producao`.
2. No painel, em Integrações > Asaas: escolher o ambiente e colar a chave (`PUT /painel/integracoes/pagamento/asaas` com `{ ambiente, credenciais: { chaveApi } }`). Só o dono.
3. Testar (o worker chama `GET /v3/webhooks?limit=1`) e ativar.

O que fica guardado (cifrado, contexto `integracao:<loja>:pagamento:asaas`): `{ chaveApi, tokenWebhook }`. O `tokenWebhook` é gerado pela API em todo `PUT` (32 bytes, base64url) e só será usado na 3c, como `authToken` do webhook. A resposta traz só a dica (`…` e os 4 últimos caracteres da chave). A chave e o token nunca aparecem em resposta, evento, auditoria ou log.

## Configuração (API e worker)
| Variável | Padrão | Uso |
|---|---|---|
| `ASAAS_URL_SANDBOX` | `https://api-sandbox.asaas.com/v3` | Integrações com `ambiente = sandbox`. |
| `ASAAS_URL_PRODUCAO` | `https://api.asaas.com/v3` | Integrações com `ambiente = producao`. |
| `ASAAS_TIMEOUT_MS` | `10000` | Tempo máximo de cada chamada (estourou: `provedor_indisponivel`, a fila repete). |
| `PERMITIR_ASAAS_EM_PRODUCAO` | `nao` | Com `NODE_ENV=production`, o Asaas só aparece com `sim`. Não liberar antes da 3c. |

Em produção as duas URLs precisam ser https, e o ambiente `sandbox` só vale onde os adaptadores falsos valem (no sandbox qualquer um confirma uma cobrança sem dinheiro): o `PUT` responde 400 `ambiente_indisponivel`. Os testes apontam as duas URLs para o servidor falso.

## Endpoints usados
| Operação | Chamada | Observação |
|---|---|---|
| Teste de conexão | `GET /webhooks?limit=1` | Leve e autenticado. Na 3c também cria ou atualiza o webhook. |
| Cobrança existente | `GET /payments?externalReference=<chave>` | Idempotência: o Asaas não tem cabeçalho próprio. A primeira não apagada com a mesma referência é reaproveitada. |
| Cliente | `GET /customers?cpfCnpj=<cpf>` e, se não houver, `POST /customers` | Só `name`, `cpfCnpj` e `notificationDisabled: true` (o Asaas não manda e-mail nem SMS ao comprador; sem notificações, o e-mail não vai). Reaproveita só cliente não apagado e com notificações desligadas (um criado à mão pelo lojista não). A API do Asaas aceita duplicados, por isso a busca antes. |
| Nova cobrança | `POST /payments` | `billingType: PIX`, `value` em reais, `dueDate` = data do fim do Pix em `America/Sao_Paulo`, `externalReference` = chave de idempotência (UUID), `description` fixa sem dado pessoal. |
| Código Pix | `GET /payments/{id}/pixQrCode` | O `payload` precisa ser um BR Code válido (`validarBrCode`). |
| Consulta | `GET /payments/{id}` | 404: desconhecida. Só conta como nossa se a `externalReference` for UUID, e a confirmação exige que seja a chave do pagamento. |

Cabeçalhos: `access_token` (a chave), `User-Agent: ecommerce-plataforma/<APP_VERSION>`, `Content-Type: application/json`. Sem redirecionamento; corpo da resposta até 256 KB.

## Status
| Asaas | Normalizado |
|---|---|
| `RECEIVED`, `CONFIRMED`, `RECEIVED_IN_CASH` | `pago` |
| `REFUNDED`, `CHARGEBACK_*` | `estornado` |
| `deleted: true` (qualquer status) | `cancelado` |
| `PENDING`, `OVERDUE`, `AWAITING_RISK_ANALYSIS`, `REFUND_REQUESTED`, `REFUND_IN_PROGRESS` e qualquer outro | `pendente` |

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
| Mesma chave com outro valor | `chave_reutilizada` | não |

Não repetível na cobrança: o pagamento é cancelado e o job vai para `eventos-problema` (`provedor_pagamento:<código>`). Repetível: a fila tenta de novo com espera crescente. No log: método, caminho sem consulta, status e o `errors[].code` do Asaas (só se for um identificador `^[a-z0-9_]{1,64}$`).

## Limites e IPs
- Limite de requisições e prefixos de chave por ambiente: sem resposta clara na doc até agora (página "Limites da API" não conferida). O 429 já é tratado.
- Webhook (3c): o `authToken` tem de 32 a 255 caracteres, sem espaço; cada conta tem até 10 webhooks; o token não volta na listagem (só `hasAuthToken`). IPs de produção: 52.67.12.206, 18.230.8.159, 54.94.136.112 e 54.94.183.101 (o sandbox pode usar outros).

## Testes
- Servidor falso: `apps/api/test/apoio/asaas-falso.ts` (`node:http` na porta 0, uma conta por chave, alavancas de falha, atraso, QR inválido e cobrança apagada).
- Unitários: `apps/api/src/modules/pagamentos/asaas/tests/`.
- e2e: `apps/api/test/pagamentos/asaas.e2e.spec.ts`.
- Manual opcional no sandbox: chave só em `apps/api/.env` local (nunca no repositório). Conectar pelo painel no ambiente `sandbox`, testar e ativar; fazer um pedido Pix pela loja, ver o QR, pagar pelo painel do sandbox e esperar a expiração confirmar o pedido.

## Pendências
- **3c:** webhook automático, validação do `asaas-access-token` em tempo constante, IPs oficiais fora do balde global de falhas, cache negativo de "loja sem integração", `API_URL_PUBLICA`.
- Conciliação: apagar a cobrança no Asaas quando o pedido expira; apagar a sobra se duas entregas simultâneas criarem duas cobranças; estorno.
- Cartão (tokenização no script do Asaas) depois do Pix.
