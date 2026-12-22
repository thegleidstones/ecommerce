# Resend (e-mail transacional)

Adaptador de `ProvedorEmail` (`apps/api/src/modules/emails/`), feito na etapa 6, fatia 1 (gatilhos da entrega e do prazo na 2a, webhook na 2c, convite do dono na 3a, senha do lojista na 3b, avisos ao lojista na 4a, na 4b e na 4c). Só o worker envia; só a API recebe o webhook. Decisões em `docs/decisoes/0010-email.md`. Documentação oficial: resend.com/docs.

## Como funciona
1. Um dos eventos abaixo chega ao consumidor `email-pedido`, que põe um job na fila `emails` só com ids.
2. O job relê o pedido, confere estado, prazo e teto e chama `POST /emails` com `Idempotency-Key` igual ao id da linha em `emails_pedido`.
3. O desfecho fica na linha: `enviado`, `ignorado` (com o motivo) ou `falhou` (com o código).

| Evento | E-mail | Sai se |
|---|---|---|
| `pagamento.criado` | `pedido_recebido` | Pedido aguardando, cobrança no prazo e teto por destinatário |
| `pedido.pago` | `pedido_pago` | Pago há até 12 h |
| `pedido.expirado` | `pedido_expirado` | Expirado há até 12 h, "recebido" enviado e nenhum pagamento recebido |
| `pedido.cancelado` | `pedido_cancelado` | Pedido que estava pago, cancelado há até 12 h |
| `envio.postado` | `pedido_enviado` | Envio ainda `postado`, há até 12 h |
| `envio.entregue` | `pedido_entregue` | Envio `entregue`, há até 12 h |

O **convite do dono** (`convite.criado`, fatia 3a) usa a mesma fila, com o consumidor `email-convite`, e sai se o convite ainda está aberto e no prazo. A `Idempotency-Key` é o id do convite, não há linha no banco e o desfecho fica só no log. Vai sem `tags` e sem `reply_to`.

Os e-mails de **senha do lojista** (fatia 3b) seguem o mesmo caminho, com o consumidor `email-senha`: o link para redefinir (`senha.redefinicao_solicitada`), enquanto estiver aberto e no prazo de 1 hora, e o aviso de senha alterada (`senha.alterada`), até 12 h depois da troca. A `Idempotency-Key` é o id do link no primeiro e o do evento no segundo.

Os **avisos ao lojista** (fatias 4a a 4c) usam o consumidor `email-aviso`: pedido pago, pagamento a devolver, contestação aberta ou encerrada, estorno feito no provedor, devolução que falhou, etiqueta com falha, pedido não entregue e Melhor Envio desconectado. Vai um e-mail para cada dono e gerente com senha criada, se o fato ainda vale e tem até 12 h. O de pedido pago não vai para quem o desligou em Minha conta. A `Idempotency-Key` é `<evento>_<pessoa>`. Também saem sem `tags` e sem `reply_to`, com o desfecho só no log.

| Resposta do Resend | Tratamento |
|---|---|
| 2xx com `id` | Enviado |
| 409 `invalid_idempotent_request` | Enviado, sem id: a chave só fica guardada quando o primeiro envio deu certo |
| Outro 409, 429, 5xx, tempo esgotado, rede ou 2xx ilegível | A fila repete |
| 401 e 403 | `falhou` com `credenciais_invalidas` e log de erro |
| 400, 422 e outros | `falhou` com `requisicao_recusada` |

O `User-Agent` é obrigatório: sem ele o Resend responde 403.

`reply_to` leva o e-mail de contato da loja (fatia 2b), só o endereço. Sem contato, o campo não é enviado. Se o contato mudar entre duas tentativas, o corpo muda e a chave já usada responde 409 `invalid_idempotent_request`, tratado como enviado.

## Webhook (devolução e reclamação)
`POST /webhooks/email/resend`, na API. Cada envio leva em `tags` a loja (`loja`) e o id em `emails_pedido` (`email`), que voltam no aviso.

| Evento | Grava em `emails_pedido.entrega` |
|---|---|
| `email.bounced` | `devolvido`. Tipo `Transient` ou `Temporary`: nada. Subtipo `Suppressed` ou `OnAccountSuppressionList`: `bloqueado` |
| `email.complained` | `reclamado` (nada o troca) |
| `email.suppressed` | `bloqueado` |

| Resposta | Quando |
|---|---|
| 200 | Gravado, repetido (`svix-id`), evento sem interesse ou e-mail desconhecido |
| 401 | Assinatura inválida ou relógio com mais de 5 min de diferença |
| 429 | Mais de 30 assinaturas inválidas do mesmo IP em 15 min |
| 404 | `RESEND_SEGREDO_WEBHOOK` não definida |

Assinatura do Svix: HMAC-SHA256 de `svix-id.svix-timestamp.corpo cru`, em base64, no cabeçalho `svix-signature` (`v1,...`, uma ou várias).

## Configuração (worker, menos o segredo do webhook)
| Variável | Padrão | Uso |
|---|---|---|
| `EMAIL_PROVEDOR` | `falso` | `resend` liga o envio. |
| `EMAIL_REMETENTE` | — | Só o endereço, num domínio verificado. O nome da loja entra no envio. |
| `EMAIL_NOME_PLATAFORMA` | — | Obrigatória com o Resend. Assina os e-mails ao lojista (convite, senha e avisos). |
| `PAINEL_URL` | — | Obrigatória no worker: links do convite, da redefinição de senha e dos avisos. Com o Resend em produção, só https. |
| `RESEND_CHAVE_API` | — | Segredo: cofre do ambiente. Use permissão só de envio. |
| `RESEND_URL` | `https://api.resend.com` | Em produção, só https. |
| `RESEND_TIMEOUT_MS` | `10000` | Tempo por chamada. |
| `EMAILS_LIGADOS` | `sim` | `nao` não consome a fila. |
| `RESEND_SEGREDO_WEBHOOK` | — | **Só a API.** Segredo `whsec_...` do webhook: cofre do ambiente. |

## Preparar a conta (produção)
1. Criar a conta, com segundo fator e acesso só a quem precisa: o painel pode mostrar o corpo dos e-mails, e os do convite e da redefinição trazem o link da senha (conferir por quanto tempo ele guarda). Criar uma chave de API só com permissão de envio.
2. Adicionar o domínio de envio, de preferência um subdomínio próprio (ex.: `email.exemplo.com.br`), na região de São Paulo.
3. Criar no DNS os registros que o painel mostrar (SPF e DKIM) e esperar a verificação.
4. Criar o registro DMARC do domínio, começando por `p=none` para observar, e endurecer depois.
5. Deixar **desligado** o rastreio de cliques do domínio (é o padrão): ele troca os links por endereços do Resend, e os do convite e da redefinição levam o token da senha.
6. Definir as variáveis no worker e reiniciá-lo.
7. Cadastrar o webhook com a URL `https://api.<domínio>/webhooks/email/resend` e os eventos `email.bounced`, `email.complained` e `email.suppressed`. Copiar o segredo para `RESEND_SEGREDO_WEBHOOK` na API e reiniciá-la. Conferir com o teste do painel do Resend: sem a variável, a API responde 404 e o painel do lojista não mostra problema nenhum.

## Limites
- **Chamadas:** o worker envia até 8 por segundo, somadas todas as réplicas. O plano adotou 10 por segundo por equipe como limite do Resend; conferir na conta.
- **Cota diária e mensal:** passar dela responde 429 e a fila repete por cerca de 6 h. Preço e cota: conferir no site antes de contratar, porque as fontes consultadas divergem.
- **Chave de idempotência:** vale 24 h.

## Testar
- **Automático:** `apps/api/test/apoio/resend-falso.ts`, nunca o Resend de verdade.
- **Local, sem conta:** `pnpm --filter @ecommerce/api demo:resend` sobe o servidor falso, mostra as variáveis para o `.env` e lista os e-mails recebidos em `http://127.0.0.1:3997`. `devolver N`, `reclamar N` e `bloquear N` mandam à API local o aviso do e-mail N da lista.
- **Real:** com a chave da conta, comprar informando `delivered@resend.dev`, endereço de teste do Resend. Para o webhook, `bounced@resend.dev` e `complained@resend.dev`.

## Pendências
- Envio real, entrega e aparência nos leitores de e-mail (Gmail, Outlook): **não verificados**.
- Conta, domínio e DNS, antes dos pilotos.
- Aviso real do webhook: **não verificado** (falta conta e domínio).
