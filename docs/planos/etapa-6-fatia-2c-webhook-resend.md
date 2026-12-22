# Etapa 6, fatia 2c: webhook do Resend (devolução e reclamação)

## Context
Hoje `emails_pedido.estado = 'enviado'` só quer dizer "aceito pelo Resend". Se o e-mail do comprador volta ou é marcado como spam, ninguém fica sabendo. Esta fatia recebe o aviso do Resend e o mostra ao lojista no detalhe do pedido, para ele usar o telefone.

Base: seção "Fatia 2c" do plano da etapa 6 (`planeje-a-etapa-o-quirky-salamander-of-...md`), já decidido em 22/12/2026.

## Ajustes ao plano da etapa, depois de ler a documentação do Resend
| Ponto | Plano da etapa | Agora | Por quê |
|---|---|---|---|
| Devolução temporária | Ignorar `Transient` | Ignorar `Transient` **e** `Temporary` | A página do evento cita `Temporary`. |
| `email.bounced` com `subType: Suppressed` ou `OnAccountSuppressionList` | `devolvido` | `bloqueado` | O endereço já estava na lista de bloqueio, talvez por causa de outra loja. É o caso do texto de `bloqueado`. |

O resto segue o plano. O formato das `tags` foi conferido (lista de `{name, value}` no envio, objeto no aviso; UUID é aceito), e o vetor de assinatura do Svix confere com `node:crypto`.

## Implementação

**0. Preparo:** copiar este plano para `docs/planos/etapa-6-fatia-2c-webhook-resend.md`. Skill `docker-subir-etapa`: `redis` (o Postgres dos e2e vem do Testcontainers) e `postgres` para a conferência local.

**1. Contrato** (`packages/contratos/src/pedidos/painel.ts`)
- `emailProblemaSchema = z.enum(['devolvido', 'reclamado', 'bloqueado'])`.
- `clientePedidoPainelSchema.emailProblema`: `.nullable().default(null)` (o painel novo aceita a API antiga).

**2. Banco** (`infra/banco/schema/emails.ts`, migração `0032_emails_devolucao`)
- Colunas `entrega` e `entrega_em`. CHECK dos três valores e CHECK de que as duas andam juntas.
- `GRANT UPDATE (entrega, entrega_em) ON emails_pedido TO app`, escrito à mão no fim do SQL gerado.

**3. Envio**
- `MensagemEmail.etiquetas: Record<string, string>` (`provedor-email.ts`); `provedor-email-resend.ts` as manda em `tags`.
- `emails-pedido.service.ts`: `{ loja: tenantId, email: emailId }`. São fixas por linha, então a repetição manda o mesmo corpo.

**4. Webhook** (`apps/api/src/modules/emails/`, no molde de `frete/webhooks-frete.{controller,service}.ts`)
- `assinatura-svix.ts`: função pura. HMAC-SHA256 de `id.timestamp.corpo cru`, tolerância de 5 min para os dois lados, `timingSafeEqual`, várias assinaturas `v1,` no cabeçalho.
- `webhooks-email.controller.ts`: `POST /webhooks/email/resend`, `@Publica`, `@Webhook`, `no-store`, 200.
- `webhooks-email.service.ts`:
  1. Sem `RESEND_SEGREDO_WEBHOOK`: 404.
  2. Assinatura antes de tudo. Inválida: 401, e 429 depois de 30 falhas por IP (`LimitesService.contarPorIp`, `redeDoIp`).
  3. Lê só tipo, `email_id`, as duas tags e o tipo da devolução. Evento sem interesse, sem tag ou malformado: 200 sem gravar.
  4. No contexto da loja da tag (RLS), busca a linha por loja e id, com `id_externo` igual ao `email_id` ou nulo. Não achou: 200 e log sem ids do corpo.
  5. Na mesma transação: insere em `webhooks_recebidos` (provedor `resend`, chave `svix-id`, corpo só `{ tipo, emailId }`); se for novo, faz `UPDATE` de `entrega` e `entrega_em`, com `entrega is distinct from 'reclamado'`.
- `emails-api.module.ts`, incluído em `app.module.ts`. O worker não o carrega.
- A linha `pendente` também aceita o aviso: `concluir()` só mexe em outras colunas, então nada se perde.

**5. Configuração**
- `RESEND_SEGREDO_WEBHOOK` em `configuracao.ts`: opcional, formato `whsec_<base64>`.
- `redact` de `logger.ts`, `.env.example` e o bloco só da API em `infra/docker-compose.apps.yml`.

**6. Painel da API** (`pedidos-painel.service.ts`, `obter`): lê o problema entre os e-mails do pedido, com `reclamado` primeiro e depois o mais recente.

**7. Tela** (`detalhe-pedido.tsx`, seção "Cliente e entrega"): `Aviso` de alerta junto dos dados do cliente. Textos em `lib/textos.ts`, um por valor:
- **devolvido:** o e-mail voltou, o endereço pode estar errado; fale pelo telefone.
- **reclamado:** o cliente marcou nosso e-mail como spam e não recebe mais avisos; fale pelo telefone.
- **bloqueado:** este endereço não recebe nossos e-mails; fale pelo telefone. Não diz a causa.

**8. Demonstração:** `resend-falso.ts` guarda `tags` e ganha a função que monta e assina o aviso. `demo:resend` ganha `devolver N`, `reclamar N` e `bloquear N`.

## Testes
- **Unitários:** assinatura (vetor do Svix, corpo alterado, relógio fora, segredo errado, várias assinaturas, cabeçalho ausente); `tags` no adaptador (ajustar o teste de formato exato); configuração; `redact`; contrato com e sem `emailProblema`.
- **e2e novo** `test/emails/webhooks-email.e2e.spec.ts`:
  - cada evento e cada tipo de devolução; aviso repetido; `reclamado` seguido de `devolvido`;
  - tag de outra loja, sem tag, `email_id` diferente, `id_externo` nulo, linha ainda `pendente`;
  - 401, 429, 404 sem segredo; nada do destinatário no banco.
- **e2e ajustados:** `emails` (etiquetas no envio e aviso antes de `enviado`), `pedidos/painel` (`emailProblema` e a precedência), `isolamento/banco` (colunas com UPDATE e os CHECKs novos).

## Documentação
- `docs/decisoes/0010-email.md`: seção da 2c e, nos limites:
  - **exceção registrada** à regra de confirmar na API do provedor: só informa, não muda o pedido, e a chave é só de envio e fica no worker;
  - o bloqueio vale para a conta toda do Resend, então atinge o comprador em outras lojas;
  - e-mails enviados antes desta fatia não têm tag, e o aviso deles é ignorado;
  - deploy: migração, depois API e worker.
- `docs/integracoes/resend.md`: cadastro do webhook (URL, os três eventos, segredo) e a variável. Roteiro em `docs/planos/etapa-5-pagamentos-frete-fiscal.md`.

## Verificação
1. `pnpm turbo run lint typecheck test build --filter=...[origin/main]` e `pnpm format:check`.
2. `pnpm --filter @ecommerce/api test:e2e` com `test/emails`, `test/pedidos/painel` e `test/isolamento`.
3. Ponta a ponta com `demo:resend`: comprar na loja, `devolver N` e ver o aviso no pedido, também a 375 px.
4. Agente `seguranca-revisor`, correções e testes de novo.
5. Commit local, sem push: "E-mail (6, fatia 2c): devolução e reclamação". Skill `docker-parar-tudo`.

**Não será verificado:** aviso real do Resend, por falta de conta e domínio.
