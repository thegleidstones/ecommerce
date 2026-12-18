# Provedor de pagamento falso

Adaptador de teste de `ProvedorPagamento` (`apps/api/src/modules/pagamentos/provedor-pagamento-falso.ts`), usado até o gateway real. Decisões em `docs/decisoes/0006-checkout-pedidos.md` (fatias 4a e 4b) e `docs/decisoes/0008-integracoes-pagamentos.md` (provedor por loja).

## Como ligar
- Por loja, em Integrações (etapa 5): `PUT /painel/integracoes/pagamento/falso` (corpo vazio), `POST .../falso/testar` (o worker grava `ok`) e `POST .../falso/ativar`. Só o dono. A semente já deixa o falso ativo nas lojas Aurora e Brisa.
- Só existe fora de produção, ou com `PERMITIR_ADAPTADORES_FALSOS=sim` (que só o compose local de réplicas usa). Em produção sem a liberação ele não aparece entre os provedores disponíveis, não conecta, e uma integração antiga com ele fica sem efeito (checkout 409 `pagamento_indisponivel`). Nunca num ambiente com lojas reais. A variável `PROVEDOR_PAGAMENTO` não existe mais.
- Sem credencial, custo ou limite de requisições: não há terceiro. `testarConexao` sempre funciona.

## Como funciona
- O "provedor" é a tabela `cobrancas_falsas` (migração `0016_pagamentos_pix`), com RLS forçado e acesso só do papel `app`. Fica no banco, e não na memória, porque a API e o worker rodam em réplicas.
- Cada operação abre uma transação própria na loja do contexto, como uma chamada externa: quem chama nunca está com transação aberta.
- `criarCobranca`: o id externo (`falso_<uuid>`) e o código são derivados da loja e da chave de idempotência (UUIDv5). A mesma chave devolve a mesma cobrança, mesmo em duas réplicas ao mesmo tempo; a mesma chave com outro valor dá `ErroProvedorPagamento('chave_reutilizada', repetivel=false)`, como nos provedores reais.
- O id externo é previsível (UUIDv5 da loja e do pedido): o webhook exige assinatura HMAC, e a simulação só vale para o carrinho que criou o pedido.
- O código Pix é fictício: `PIX-DE-TESTE-NAO-PAGAR.<id externo>.<valor em centavos>`. Nenhum banco aceita, e não traz a loja nem dado do comprador.
- `consultarCobranca`: status (`pendente` ou `pago`), valor e loja, lidos sob o RLS da loja do contexto (cobrança de outra loja é `null`).
- `validarWebhook` (fatia 4b): cabeçalho `x-pagamento-falso-assinatura: t=<unix>,v1=<hex>`, com o HMAC-SHA256 de `"<t>.<loja do caminho>.<corpo bruto>"` e chave = subchave HKDF `pagamento-falso-webhook` da `CHAVE_HMAC`. Janela de 5 min nos dois sentidos e comparação em tempo constante. Corpo estrito `{ "eventoId": "<uuid>", "idExterno": "falso_<uuid>" }`. Qualquer falha devolve `null` (a rota responde 401).
- `simularPagamento` (só no falso, fora da interface): marca a cobrança como paga e grava `pagamento_falso.webhook_pendente` no outbox na mesma transação. Já paga: nada muda.
- Cartão (etapa 5, fatia 4a): `criarCobranca` com `metodo: cartao` devolve a cobrança sem código Pix nem página de pagamento (o código fictício fica só na tabela); a loja paga pelo botão de teste, como no Pix. A mesma chave com outra forma de pagamento não é conferida (o falso não guarda o método).
- `cancelarCobranca` (4a): marca a cobrança pendente como `cancelado` (depois disso a simulação não a paga); já paga, `ja_paga`; de outra loja, `inexistente`.
- `estornar`: não suportado (erro não repetível).

## Fluxo da cobrança (fatia 4a)
1. O checkout cria o pedido e grava `pedido.criado` no outbox.
2. No worker, `CobrancaPedidoConsumidor` grava o `pagamento` `pendente` (chave UUIDv5 do pedido), chama `criarCobranca` fora de transação (prazo: 3 min antes do fim da reserva) e grava o código, o prazo e `pagamento.criado`. Erro não repetível ou código fora do formato cancelam o pagamento.
3. A página `/pedido/[id]` da loja se atualiza sozinha até o código aparecer.

## Fluxo da confirmação (fatia 4b)
1. Na página do pedido, o botão "Simular pagamento (teste)" (só quando a resposta traz `simulavel: true`) chama `POST /vitrine/pedidos/:id/simular-pagamento`, que responde 202. Em produção (compose de réplicas), só com `PERMITIR_SIMULAR_PAGAMENTO=sim`.
2. O worker (`WebhookFalsoConsumidor`) envia o webhook assinado para `${API_URL_INTERNA}/webhooks/pagamentos/falso/<loja>`. `API_URL_INTERNA` é obrigatória no worker onde o falso vale (`http://api:3000` no compose; `http://localhost:3000` no `.env.example`).
3. A API confere a assinatura e grava `webhooks_recebidos` e `pagamento.notificado` na mesma transação (repetido: 200 sem novo evento).
4. `ConfirmacaoPagamentoConsumidor` consulta a cobrança, confere o valor e deixa o pedido `pago` (reservas baixadas, `pedido.pago` e `pagamento.aprovado`). Valor diferente ou pedido já encerrado gravam `pagamento.divergente`.

Para testar à mão sem o botão: o corpo exato e o cabeçalho podem ser gerados com `assinarWebhookFalso(chaveWebhookFalso(CHAVE_HMAC), lojaId, corpo)`.

## Limites e pendências
- Aceita Pix e cartão (a Aurora da semente aceita os dois; a Brisa, só Pix). O cartão do falso não tem página de pagamento: só o botão de teste.
- Conciliação: não há divergência possível com o falso além das provocadas em teste; a rotina de conciliação entra com o gateway real.
