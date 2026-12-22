# Etapa 6, fatia 1: e-mail transacional (base com Resend, pedido recebido e pago)

## Contexto
O frete (8a a 8e) está concluído no código. O comprador ainda não recebe nada depois da compra, e a página do pedido só abre no navegador que comprou (cookie do carrinho). Quem fecha a aba perde o código Pix. Esta fatia cria a base de envio e os dois primeiros e-mails ao comprador.

**Decidido com o usuário em 21/12/2026:** a próxima etapa é o e-mail transacional; o provedor é o **Resend**, trocável; a 1ª fatia traz "pedido recebido" e "pagamento confirmado".

### Divisão da etapa
| Fatia | Conteúdo |
|---|---|
| **1 (esta)** | Fila, adaptador Resend, falso, e-mails de pedido recebido e pago |
| 2 | Enviado, entregue e expirado (os eventos de rastreio ainda não vão ao outbox); e-mail de contato da loja (`Reply-To`); webhook do Resend (devolução e reclamação) |
| 3 | Redefinir senha e convite do lojista por e-mail |
| 4 | Avisos ao lojista (pedido pago, divergência, contestação, etiqueta com falha) |

## Decisões de desenho
| Ponto | Escolha | Por quê |
|---|---|---|
| Gatilho do "recebido" | `pagamento.criado`, não `pedido.criado` | Só aí existem o código Pix e a fatura do cartão, que vão no e-mail. |
| Gatilho do "pago" | `pedido.pago` | Já é gravado por `PedidosService.transicionar`, inclusive no pagamento tardio. |
| Isolamento | Fila própria `emails`; o consumidor do outbox só enfileira | O Resend lento ou fora do ar não pode atrasar pagamento nem frete. |
| Não repetir | Linha única por `(loja, pedido, tipo)` e `Idempotency-Key` = id da linha | A chave do Resend vale 24 h, e a linha cobre o resto. |
| Prazo | "Recebido" só com o pedido aguardando e a reserva no prazo; "pago" até 12 h depois de `pago_em` | Fica dentro das 24 h da chave e não dispara e-mails de pedidos antigos. |
| Conteúdo | Sem nome, CPF, telefone ou endereço do comprador | Reduz dado pessoal no provedor. O nome é texto livre: um robô poderia usá-lo para mandar golpe a terceiros com o nosso domínio. |
| Abuso | No máximo 5 "recebidos" por destinatário, por loja, em 24 h | Alguém pode informar o e-mail de outra pessoa no checkout. Soma-se ao Turnstile. |
| Remetente | `"<nome da loja>" <EMAIL_REMETENTE>`, um domínio da plataforma | O lojista não configura DNS. |
| Link do pedido | Não vai no e-mail; o texto diz para abrir a página no mesmo navegador | A página exige o cookie. Link assinado é decisão à parte. |
| Resposta do comprador | Sem `Reply-To`; o texto diz que o e-mail não recebe respostas | O único e-mail da loja no banco é o do remetente do frete, informado para outro fim. |

Nenhuma rota nem tela muda, então `packages/contratos` fica como está.

## Implementação

**0. Início.** Salvar este plano em `docs/planos/etapa-6-fatia-1-email.md`. Skill `docker-subir-etapa` (Postgres e Redis).

**1. Banco** (skill `nova-tabela-multitenant`): `apps/api/src/infra/banco/schema/emails.ts` e migração `0029_emails_pedido` (`db:generate` mais SQL à mão, no padrão da `0027_envios.sql`).
- `emails_pedido`: `id`, `tenant_id`, `pedido_id` (FK composta), `tipo` (`pedido_recebido`, `pedido_pago`), `estado` (`pendente`, `enviado`, `ignorado`, `falhou`), `provedor`, `id_externo`, `erro_codigo` (`^[a-z0-9_]{1,64}$`), `enviado_em`, marcas de tempo.
- Único `(tenant_id, pedido_id, tipo)`; índice `(tenant_id, tipo, created_at)` para o teto; CHECK `(estado = 'enviado') = (enviado_em is not null)`.
- RLS forçado; `app` com SELECT, INSERT e UPDATE só das colunas que mudam; sem DELETE. O destinatário **não** é gravado: é relido do pedido.

**2. Módulo `apps/api/src/modules/emails/`** (só no worker; skill `novo-adaptador-integracao`)
- `provedor-email.ts`: interface `ProvedorEmail.enviar({ chaveIdempotencia, remetente, para, assunto, html, texto })` → `{ idExterno }`. `ErroProvedorEmail` estende `ErroProvedorIntegracao` (`modules/integracoes/erro-provedor.ts`).
- `provedor-email-resend.ts`: `POST {RESEND_URL}/emails` com `fetch`, sem SDK, no molde de `verificador-humano-turnstile.ts` (`AbortSignal.timeout`, `redirect: 'error'`, `lerComTeto`, nunca o erro original).

  | Resposta | Tratamento |
  |---|---|
  | 2xx com `id` | Enviado |
  | 409 `invalid_idempotent_request` | Enviado, sem id: a chave só fica guardada quando o 1º envio deu certo |
  | 409 `concurrent_idempotent_requests`, 429, 5xx, timeout, rede, 2xx ilegível | Repetível |
  | 401 e 403 | Não repetível, `credenciais_invalidas`, log de erro |
  | 400, 422 e outros | Não repetível, `requisicao_recusada` |

- `provedor-email-falso.ts`: guarda as mensagens em memória (com teto) e registra só o tipo no log.
- `modelos/`: funções puras `pedidoRecebido` e `pedidoPago` → `{ assunto, html, texto }`. HTML com estilos em linha e escape de todo valor; itens, frete, total, prazo no fuso de São Paulo, código Pix ou botão da fatura. Sem biblioteca nova. O nome da loja perde quebras de linha, aspas e `<>` antes de ir ao remetente e ao assunto.
- `emails-pedido.service.ts`, método `enviar(pedidoId, tipo)`:
  1. Transação curta: insere a linha (ou reaproveita a existente); se já concluída, para. Relê pedido, itens, pagamento e nome da loja sob RLS. Confere estado, prazo e teto; fora deles, `ignorado` com o motivo.
  2. Envia **fora** da transação.
  3. Outra transação: `enviado` com id e data, ou `falhou` com o código. Erro repetível mantém `pendente`.
- `email-pedido.consumidor.ts`: trata `pagamento.criado` (pedido em `dados.pedidoId`) e `pedido.pago` (pedido em `agregadoId`); valida com Zod e enfileira com id determinístico `<tipo>_<tenant>_<pedido>`.
- `tarefas-emails.ts`: consumidor da fila, no molde de `modules/frete/tarefas-renovacao.ts` (`executarJobDaLoja`, `erroSaneado`, encerramento gracioso). Concorrência 2; `limiter` de 8 por segundo (o Resend limita a 10 por equipe); 12 tentativas com espera exponencial a partir de 10 s (cerca de 6 h). Na última falha, grava `falhou`.
- `emails-worker.module.ts`: fila, provedor escolhido pela configuração (molde de `verificacao-humana.module.ts`), serviço e tarefas.

**3. Ligações**
- `infra/filas/filas.ts`: `FILA_EMAILS`, nome `emails` e schema do job (`tenantId`, `pedidoId`, `tipo`): só ids, nunca o endereço.
- `worker.module.ts`: importar o módulo e registrar o consumidor **por último** na lista.
- `config/configuracao.ts`: `EMAIL_PROVEDOR` (`falso` | `resend`, padrão `falso`), `EMAIL_REMETENTE`, `RESEND_CHAVE_API`, `RESEND_URL` (padrão `https://api.resend.com`), `RESEND_TIMEOUT_MS` (10 s), `EMAILS_LIGADOS`. Em `validarConfiguracaoDoServico`, **só no worker**: o falso é recusado em produção sem `PERMITIR_ADAPTADORES_FALSOS`; com `resend`, chave e remetente são obrigatórios e a URL é https em produção.
- `infra/logs/logger.ts`: ocultar `RESEND_CHAVE_API`, `para`, `html` e `texto`.
- `.env.example` e `infra/docker-compose.apps.yml`: as variáveis só no worker. `test/setup-ambiente.ts`: `EMAILS_LIGADOS=nao`.

**4. Documentação.** `docs/decisoes/0010-email.md`, `docs/integracoes/resend.md` (conta, domínio em São Paulo, SPF, DKIM, DMARC, limites), roteiro em `docs/planos/etapa-5-pagamentos-frete-fiscal.md` e uma linha no `CLAUDE.md`. Dúvida para o jurídico: e-mail do comprador e itens do pedido passam pelo Resend (aviso de privacidade e transferência internacional).

## Testes
- **Unitários:** cada linha da tabela de respostas; chave e destinatário nunca em erro ou log; modelos (HTML malicioso no nome do produto e da loja, quebra de linha no remetente, Pix, cartão com e sem fatura, nenhum dado pessoal do comprador); configuração (falso em produção; `resend` sem chave; a API sobe sem as variáveis).
- **e2e** `apps/api/test/emails/emails.e2e.spec.ts`, com `test/apoio/resend-falso.ts` (molde de `turnstile-falso.ts`):
  - do evento ao envio, nos dois tipos;
  - evento repetido e dois processos ao mesmo tempo: um e-mail só;
  - resposta perdida depois do envio: repete com a mesma chave e não duplica;
  - pago antes do "recebido" sair, reserva vencida e pedido pago há mais de 12 h: `ignorado`;
  - 6º "recebido" ao mesmo destinatário: `ignorado`; em outra loja, sai;
  - 5xx mantém `pendente`; 401 vira `falhou`; última tentativa vira `falhou`;
  - job com o pedido de outra loja: nada é enviado nem gravado.
- **Isolamento:** `emails_pedido` na matriz de `test/isolamento/banco.e2e.spec.ts`.

## Verificação
1. `pnpm turbo run lint typecheck test build --filter=@ecommerce/api...` e `pnpm format:check`.
2. e2e: `emails`, `isolamento`, `eventos`, `pagamentos/cobranca`, `pagamentos/confirmacao` e `pedidos`.
3. Ponta a ponta local: script `demo:resend` (molde de `demo:melhor-envio`), que sobe o Resend falso e mostra os e-mails recebidos numa página. Worker com `EMAIL_PROVEDOR=resend` e `RESEND_URL` apontando para ele. Comprar na loja Aurora, simular o pagamento, conferir **um** e-mail de cada tipo e vê-los no navegador a 375 px.
4. Agente `seguranca-revisor` → correções → commit local "E-mail (6, fatia 1): base com Resend, pedido recebido e pago", sem push → skill `docker-parar-tudo`.

## Depende de você (não bloqueia a implementação)
- Conta no Resend e chave de API, para o teste real (endereço `delivered@resend.dev`).
- Domínio de envio, com os registros de DNS, antes dos pilotos.
- Conferir preço e cota no site do Resend: as fontes que encontrei divergem.

## Fora do escopo
Demais e-mails (fatias 2 a 4), situação do e-mail no painel, reenvio manual, logo e cores da loja no e-mail, link assinado do pedido, domínio de envio próprio do lojista e WhatsApp.

## Como executar (sessão nova, depois do `/clear`)
```
Implemente a etapa 6, fatia 1, seguindo o plano em C:\Users\gleid\.claude\plans\planeje-a-proxima-etapa-fatia-ancient-wozniak-of-00002f81-e318-43d1-99e6-fd457584ad57.md
```
