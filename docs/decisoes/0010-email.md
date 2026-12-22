# 0010: E-mail transacional (Resend)

Data: 21/12/2026. Situação: **Decidido** (etapa 6, fatia 1 feita em 21/12/2026). Plano: `docs/planos/etapa-6-fatia-1-email.md`. Integração: `docs/integracoes/resend.md`.

**Decidido com o usuário em 21/12/2026:** a etapa seguinte ao frete é o e-mail transacional; o provedor é o **Resend**, trocável; a primeira fatia traz "pedido recebido" e "pagamento confirmado" ao comprador.

Diferente do pagamento e do frete, o provedor é **da plataforma**, não de cada loja: uma conta, uma chave e um domínio de envio.

## Fatia 1: base e e-mails do pedido

| Tema                  | Decisão                                                                                                                                                | Motivo                                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| Gatilho do "recebido" | `pagamento.criado`, não `pedido.criado`.                                                                                                               | Só aí existem o código Pix e a fatura do cartão, que vão no e-mail.                                                             |
| Gatilho do "pago"     | `pedido.pago`.                                                                                                                                         | Já é gravado por `PedidosService.transicionar`, inclusive no pagamento tardio.                                                  |
| Isolamento            | Fila própria `emails`. O consumidor do outbox só enfileira, e é o último da lista.                                                                     | O Resend fora do ar não atrasa pagamento nem frete.                                                                             |
| Não repetir           | Tabela `emails_pedido` (migração `0029_emails_pedido`), uma linha por loja, pedido e tipo. O id dela é a `Idempotency-Key`.                            | A chave do Resend vale 24 h; a linha cobre o resto.                                                                             |
| Prazo                 | "Recebido" só com o pedido aguardando e a cobrança no prazo; "pago" até 12 h depois de `pago_em`.                                                      | Com as 6 h de repetição, fica dentro das 24 h da chave, e não dispara e-mail de pedido antigo.                                  |
| Repetição             | 12 tentativas, de 10 s em diante, dobrando (cerca de 6 h). No fim, `falhou`. Recusa definitiva (400, 401, 403, 422) vira `falhou` na hora.             | Não há reenvio manual nesta fatia.                                                                                              |
| Conteúdo              | Itens, frete, total, prazo, código Pix ou botão da fatura. Sem nome, CPF, telefone ou endereço do comprador.                                           | Menos dado pessoal no provedor. O nome é texto livre: um robô poderia usá-lo para mandar golpe a terceiros com o nosso domínio. |
| Abuso                 | No máximo 5 "recebidos" por destinatário e loja em 24 h, conferido com trava no banco. O sufixo `+algo` do endereço não conta como outro destinatário. | Alguém pode informar o e-mail de outra pessoa no checkout. Soma-se ao Turnstile.                                                |
| Remetente             | `"<nome da loja>" <EMAIL_REMETENTE>`, num domínio da plataforma. O nome perde quebras de linha, aspas, `<`, `>` e caracteres invisíveis.               | O lojista não configura DNS.                                                                                                    |
| Link do pedido        | Não vai no e-mail. O texto diz para abrir a página no mesmo navegador.                                                                                 | A página exige o cookie do carrinho. Link assinado é decisão à parte.                                                           |
| Resposta              | Sem `Reply-To`; o texto avisa que o e-mail não recebe respostas.                                                                                       | O único e-mail da loja no banco é o do remetente do frete, informado para outro fim.                                            |
| Destinatário          | Relido do pedido sob RLS; nunca em `emails_pedido`, na fila, no log ou em erro.                                                                        | A mensagem de erro do Resend pode repeti-lo: só o status e o nome do erro são registrados.                                      |
| Falso                 | `EMAIL_PROVEDOR=falso` é o padrão e não envia. O worker o recusa em produção sem `PERMITIR_ADAPTADORES_FALSOS`.                                        | Igual aos outros adaptadores.                                                                                                   |

## Consequências e limites conhecidos

- **Chave de API recusada:** os e-mails desse período viram `falhou` e não são reenviados. O log traz erro com `status` 401 ou 403. Falta alerta (etapa de observabilidade).
- **`ignorado` depois de envio com resposta perdida:** se o e-mail saiu, a resposta se perdeu e o pedido foi pago antes da repetição, a linha fica `ignorado` com o e-mail entregue. O comprador não é afetado.
- **`EMAILS_LIGADOS=nao`:** a fila acumula. Ao religar, o que passou do prazo é ignorado.
- **Teto só por loja e sem os pontos do Gmail:** `v.itima@gmail.com` conta como outro endereço, e cada loja tem o seu teto. Antes de abrir para muitas lojas, somar um teto global por destinatário (HMAC no Redis).
- **Texto do lojista sai com o nosso domínio:** uma loja ou produto com nome enganoso ("Banco X", "acesse golpe.com") sairia autenticado. Condição para liberar o autocadastro de lojas: revisar o nome da loja ou assinar "Loja X via Plataforma", e neutralizar endereços nos nomes.
- **Entrega não confirmada:** `enviado` quer dizer aceito pelo Resend. Devolução e reclamação dependem do webhook (fatia 2).

## Próximas fatias

| Fatia | Conteúdo                                                                                |
| ----- | --------------------------------------------------------------------------------------- |
| 2     | Enviado, entregue e expirado; e-mail de contato da loja (`Reply-To`); webhook do Resend |
| 3     | Redefinir senha e convite do lojista por e-mail                                         |
| 4     | Avisos ao lojista (pedido pago, divergência, contestação, etiqueta com falha)           |

## Dúvida para o jurídico

O e-mail do comprador e os itens do pedido passam pelo Resend, empresa fora do Brasil. Conferir o aviso de privacidade, o contrato de operador e a base para a transferência internacional (LGPD).
