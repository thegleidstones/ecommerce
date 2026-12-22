# Etapa 6, fatia 2a: e-mails de pedido enviado, entregue e expirado

## Context
A fatia 1 criou a base (fila `emails`, Resend, `emails_pedido`) e os e-mails "recebido" e "pago". Depois do pagamento, o comprador não é avisado de mais nada: só vê a postagem e a entrega se abrir a página do pedido no mesmo navegador. Quem perde o prazo também não fica sabendo. Esta fatia traz os três avisos que faltam.

**Decidido com o usuário em 21/12/2026:**
- A fatia 2 vira três, com um commit e uma revisão cada: **2a** (esta), **2b** (contato da loja) e **2c** (webhook do Resend).
- O "expirado" sai para Pix e cartão, mas só a quem recebeu o "recebido".
- O `Reply-To` virá de um campo novo e opcional no painel (2b), não do remetente do frete.

Só API e worker. Nenhuma rota, tela ou contrato muda.

## Decisões de desenho
| Ponto | Escolha | Por quê |
|---|---|---|
| Gatilho do "expirado" | `pedido.expirado` | Já é gravado por `PedidosService.transicionar`. |
| Gatilhos do frete | Eventos novos `envio.postado` e `envio.entregue`, na transação que muda o envio | O rastreio hoje só grava auditoria. |
| Onde gravar | Uma função única, chamada nos **três** pontos que podem deixar o envio postado ou entregue: `RastreioEnviosService.gravar`, `EnviosService.concluirCompra` e `EnviosService.voltar` | Os dois últimos usam o estado das etiquetas e podem cair em `postado` sem passar pelo rastreio. |
| Prazo | 12 h desde o fato: `encerrado_em`, `postado_em` ou `entregue_em` | Mesma regra do "pago": cabe nas 24 h da chave do Resend e não avisa fato antigo. |
| Datas do envio | Colunas novas `envios.postado_em` e `entregue_em` (quando soubemos, não a data da transportadora) | `updated_at` muda a cada consulta. O texto do e-mail não cita data. |
| Estado conferido no envio | "Enviado" só com o envio em `postado`; "entregue" só em `entregue` | Se a entrega chegar antes, o "enviado" vira `ignorado`. |
| `nao_entregue` | Sem e-mail | O lojista precisa agir antes; fica para a fatia 4. |
| Vários volumes | Um "enviado" por pedido, na primeira postagem; se faltar volume, o texto diz que é uma parte | A linha é única por pedido e tipo. |
| "Expirado": condições | Pedido ainda `expirado`, linha `pedido_recebido` em `enviado` e nenhum pagamento `aprovado` ou `estornado` | Herda o teto de 5 por destinatário e não diz "expirou" a quem já pagou (pagamento tardio sem saldo). |
| "Expirado": texto | Prazo acabou; não use mais o código Pix ou a fatura; se já pagou, espere a confirmação; para comprar, faça outro pedido | O pedido pode expirar sem resposta do provedor, então o texto não afirma que nada foi cobrado. |
| Dados no e-mail | Transportadora, código e link de rastreio, além dos itens. Nada de nome, CPF, telefone ou endereço | Mantém a decisão 0010. |

## Implementação

**0. Início.** Copiar este plano para `docs/planos/etapa-6-fatia-2a-emails-entrega.md`. Skill `docker-subir-etapa` (Postgres e Redis). A correção do `LoggerPino` já está no commit `cf2244e`: o texto de `logger.warn({ ... }, 'texto')` sai em `msg`, sem `redact`, então use só texto fixo.

**1. Banco** (skill `nova-tabela-multitenant`): migração `0030`, no molde da `0028_rastreio.sql`.
- `schema/emails.ts`: CHECK `emails_pedido_tipo_valido` aceita também `pedido_expirado`, `pedido_enviado` e `pedido_entregue`.
- `schema/envios.ts`: `postado_em` e `entregue_em`, nulas. `GRANT UPDATE (postado_em, entregue_em) ON envios TO app`. Sem CHECK de coerência: os envios já entregues não têm a data.

**2. Eventos do envio** (skill `novo-evento-outbox`), em `apps/api/src/modules/frete/`
- `envios.ts`: `EVENTO_ENVIO_POSTADO` e `EVENTO_ENVIO_ENTREGUE`.
- Arquivo novo `entrega-envio.ts`, `registrarEntrega(tx, { tenantId, envioId, pedidoId, estado })`: fora de `postado` e `entregue`, não faz nada. Senão, preenche a data com `coalesce(<coluna>, now())` e chama `gravarEventoOutbox` (`infra/banco/outbox.ts`) com `agregadoId` = envio, `dados: { envioId, pedidoId }` e chave `<evento>:<envioId>`, que evita a repetição.
- Chamar nos três pontos da tabela, depois do `update` que grava o estado. No rastreio, só quando `novo !== anterior`.

**3. E-mails**, em `apps/api/src/modules/emails/`
- `infra/filas/filas.ts`: três tipos novos em `tipoEmailPedidoSchema`.
- `email-pedido.consumidor.ts`: tratar `pedido.expirado` (pedido em `agregadoId`), `envio.postado` e `envio.entregue` (pedido em `dados.pedidoId`, validado com Zod). Trocar o `if` por uma tabela evento → tipo de e-mail e origem do id.
- `emails-pedido.service.ts`: `PRAZO_EMAIL_PAGO_MS` vira `PRAZO_EMAIL_MS`, para os quatro tipos. `montar` ganha os três casos, com os motivos `pedido_nao_expirado`, `sem_recebido`, `pagamento_recebido`, `envio_nao_postado` e `envio_nao_entregue`. Data nula conta como `prazo_vencido`. Separar um método por tipo.
- Rastreio: extrair `PedidosService.envioDoComprador` (`pedidos.service.ts`, perto da linha 325) para uma função com `tx` em `modules/pedidos/envio-do-comprador.ts`, usada pela página do pedido e pelo e-mail. Assim os dois mostram os mesmos códigos e links.
- Envio parcial: alguma etiqueta fora de `POSTADAS` (`frete/envios.ts`), inclusive cancelada.
- `modelos/pedido-expirado.ts`, `pedido-enviado.ts` e `pedido-entregue.ts`, sobre `montarEmail` e `paragrafo` de `base.ts`. Transportadora e código passam por `umaLinha` e `escapar`; link só `https://`. Sem código, o texto diz que ele aparece depois na página do pedido.

`worker.module.ts`, configuração e adaptador do Resend não mudam.

**4. Documentação.** `docs/decisoes/0010-email.md` (seção da 2a, próximas fatias 2b e 2c; no item do jurídico, somar o código de rastreio), `docs/integracoes/resend.md` (gatilhos), `docs/decisoes/0009-frete.md` (eventos novos) e o roteiro em `docs/planos/etapa-5-pagamentos-frete-fiscal.md`.

## Testes
- **Modelos:** Pix e cartão no expirado; enviado com um, vários e nenhum código; envio parcial; HTML malicioso na transportadora; nenhum dado pessoal.
- **`test/emails/emails.e2e.spec.ts`:** do evento ao envio nos três tipos, com evento repetido; `ignorado` em cada motivo e após 12 h; expirado e depois pago; pagamento tardio sem saldo; pedido de outra loja.
- **`test/frete/rastreio.e2e.spec.ts`:** postado e entregue gravam data e um evento cada; aviso repetido não duplica; `gerado` direto para `entregue` grava só o entregue; `nao_entregue` não grava evento.
- **`test/frete/envios.e2e.spec.ts`:** compra concluída e cancelamento recusado com etiqueta já postada gravam o evento.
- **`test/isolamento/banco.e2e.spec.ts`:** colunas novas na lista de UPDATE de `envios`.

## Verificação
1. `pnpm turbo run lint typecheck test build --filter=@ecommerce/api...` e `pnpm format:check`.
2. e2e: `emails`, `frete`, `isolamento`, `pedidos`, `eventos` e `vitrine/checkout`.
3. Ponta a ponta local, com `demo:resend` e `demo:melhor-envio`: comprar na Aurora, pagar, gerar a etiqueta, marcar como postada e entregue e conferir **um** e-mail de cada tipo. Em outro pedido, deixar o prazo vencer. Ver os três no navegador a 375 px.
4. Agente `seguranca-revisor` → correções → testes de novo → commit local "E-mail (6, fatia 2a): enviado, entregue e expirado", sem push → skill `docker-parar-tudo`.

## Limites conhecidos
- **Atraso:** sem o webhook do Melhor Envio, a postagem só é vista na varredura diária.
- **Deploy:** um worker antigo recusa job com tipo novo, e aquele e-mail se perde. Trocar todos os workers juntos; ainda não há produção.

## Próximas fatias (planejar quando chegar)
- **2b, contato da loja:** contrato, coluna ou tabela com RLS, rota e campo opcional no painel; `reply_to` no Resend; o rodapé do e-mail passa a dizer que dá para responder. Vazio: como hoje. A definir: quem edita e se o contato aparece no site da loja.
- **2c, webhook do Resend:** `tags` com loja e id do e-mail no envio (o Resend as devolve no aviso); rota pública no molde de `webhooks-frete.service.ts`; assinatura Svix sobre o corpo cru, com tolerância de tempo; deduplicação por `svix-id` em `webhooks_recebidos`; `email.bounced`, `email.complained` e `email.suppressed` gravados na linha, sem guardar o destinatário. A definir: parar de enviar a quem devolveu ou reclamou.

## Como executar (sessão nova, depois do `/clear`)
```
Implemente a etapa 6, fatia 2a, seguindo o plano em C:\Users\gleid\.claude\plans\planeje-a-etapa-6-swirling-whistle-of-e2f05f0a-cf20-42c3-8c51-a54f824e5202.md
```
