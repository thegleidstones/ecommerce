# Resend (e-mail transacional)

Adaptador de `ProvedorEmail` (`apps/api/src/modules/emails/`), feito na etapa 6, fatia 1 (gatilhos da entrega e do prazo na 2a). Só o worker o usa. Decisões em `docs/decisoes/0010-email.md`. Documentação oficial: resend.com/docs.

## Como funciona
1. Um dos eventos abaixo chega ao consumidor `email-pedido`, que põe um job na fila `emails` só com ids.
2. O job relê o pedido, confere estado, prazo e teto e chama `POST /emails` com `Idempotency-Key` igual ao id da linha em `emails_pedido`.
3. O desfecho fica na linha: `enviado`, `ignorado` (com o motivo) ou `falhou` (com o código).

| Evento | E-mail | Sai se |
|---|---|---|
| `pagamento.criado` | `pedido_recebido` | Pedido aguardando, cobrança no prazo e teto por destinatário |
| `pedido.pago` | `pedido_pago` | Pago há até 12 h |
| `pedido.expirado` | `pedido_expirado` | Expirado há até 12 h, "recebido" enviado e nenhum pagamento recebido |
| `envio.postado` | `pedido_enviado` | Envio ainda `postado`, há até 12 h |
| `envio.entregue` | `pedido_entregue` | Envio `entregue`, há até 12 h |

| Resposta do Resend | Tratamento |
|---|---|
| 2xx com `id` | Enviado |
| 409 `invalid_idempotent_request` | Enviado, sem id: a chave só fica guardada quando o primeiro envio deu certo |
| Outro 409, 429, 5xx, tempo esgotado, rede ou 2xx ilegível | A fila repete |
| 401 e 403 | `falhou` com `credenciais_invalidas` e log de erro |
| 400, 422 e outros | `falhou` com `requisicao_recusada` |

O `User-Agent` é obrigatório: sem ele o Resend responde 403.

`reply_to` leva o e-mail de contato da loja (fatia 2b), só o endereço. Sem contato, o campo não é enviado. Se o contato mudar entre duas tentativas, o corpo muda e a chave já usada responde 409 `invalid_idempotent_request`, tratado como enviado.

## Configuração (só o worker)
| Variável | Padrão | Uso |
|---|---|---|
| `EMAIL_PROVEDOR` | `falso` | `resend` liga o envio. |
| `EMAIL_REMETENTE` | — | Só o endereço, num domínio verificado. O nome da loja entra no envio. |
| `RESEND_CHAVE_API` | — | Segredo: cofre do ambiente. Use permissão só de envio. |
| `RESEND_URL` | `https://api.resend.com` | Em produção, só https. |
| `RESEND_TIMEOUT_MS` | `10000` | Tempo por chamada. |
| `EMAILS_LIGADOS` | `sim` | `nao` não consome a fila. |

## Preparar a conta (produção)
1. Criar a conta e uma chave de API só com permissão de envio.
2. Adicionar o domínio de envio, de preferência um subdomínio próprio (ex.: `email.exemplo.com.br`), na região de São Paulo.
3. Criar no DNS os registros que o painel mostrar (SPF e DKIM) e esperar a verificação.
4. Criar o registro DMARC do domínio, começando por `p=none` para observar, e endurecer depois.
5. Definir as variáveis no worker e reiniciá-lo.

## Limites
- **Chamadas:** o worker envia até 8 por segundo, somadas todas as réplicas. O plano adotou 10 por segundo por equipe como limite do Resend; conferir na conta.
- **Cota diária e mensal:** passar dela responde 429 e a fila repete por cerca de 6 h. Preço e cota: conferir no site antes de contratar, porque as fontes consultadas divergem.
- **Chave de idempotência:** vale 24 h.

## Testar
- **Automático:** `apps/api/test/apoio/resend-falso.ts`, nunca o Resend de verdade.
- **Local, sem conta:** `pnpm --filter @ecommerce/api demo:resend` sobe o servidor falso, mostra as variáveis para o `.env` e lista os e-mails recebidos em `http://127.0.0.1:3997`.
- **Real:** com a chave da conta, comprar informando `delivered@resend.dev`, endereço de teste do Resend.

## Pendências
- Envio real, entrega e aparência nos leitores de e-mail (Gmail, Outlook): **não verificados**.
- Conta, domínio e DNS, antes dos pilotos.
- Webhook de devolução e reclamação (fatia 2c).
