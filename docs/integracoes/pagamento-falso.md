# Provedor de pagamento falso

Adaptador de teste de `ProvedorPagamento` (`apps/api/src/modules/pagamentos/provedor-pagamento-falso.ts`), usado até o gateway real. Decisões em `docs/decisoes/0006-checkout-pedidos.md` (fatias 4a e 4b).

## Como ligar
- `PROVEDOR_PAGAMENTO=falso` (o padrão). Com `NODE_ENV=production`, a API e o worker não sobem com ele sem `PERMITIR_ADAPTADORES_FALSOS=sim`, que só o compose local de réplicas usa. Nunca num ambiente com lojas reais.
- Sem credencial, custo ou limite de requisições: não há terceiro.

## Como funciona
- O "provedor" é a tabela `cobrancas_falsas` (migração `0016_pagamentos_pix`), com RLS forçado e acesso só do papel `app`. Fica no banco, e não na memória, porque a API e o worker rodam em réplicas.
- Cada operação abre uma transação própria na loja do contexto, como uma chamada externa: quem chama nunca está com transação aberta.
- `criarCobranca`: o id externo (`falso_<uuid>`) e o código são derivados da loja e da chave de idempotência (UUIDv5). A mesma chave devolve a mesma cobrança, mesmo em duas réplicas ao mesmo tempo; a mesma chave com outro valor dá `ErroProvedorPagamento('chave_reutilizada', repetivel=false)`, como nos provedores reais.
- O id externo é previsível (UUIDv5 da loja e do pedido): a simulação e o webhook da 4b exigem assinatura HMAC.
- O código Pix é fictício: `PIX-DE-TESTE-NAO-PAGAR.<id externo>.<valor em centavos>`. Nenhum banco aceita, e não traz a loja nem dado do comprador.
- `consultarCobranca`: status (`pendente` ou `pago`), valor e loja, lidos sob o RLS da loja do contexto (cobrança de outra loja é `null`).
- `validarWebhook`: recusa tudo até a fatia 4b (webhook assinado com HMAC, subchave HKDF `pagamento-falso-webhook`, carimbo de tempo e janela).
- `estornar`: não suportado (erro não repetível).

## Fluxo da cobrança (fatia 4a)
1. O checkout cria o pedido e grava `pedido.criado` no outbox.
2. No worker, `CobrancaPedidoConsumidor` grava o `pagamento` `pendente` (chave UUIDv5 do pedido), chama `criarCobranca` fora de transação (prazo: 3 min antes do fim da reserva) e grava o código, o prazo e `pagamento.criado`. Erro não repetível ou código fora do formato cancelam o pagamento.
3. A página `/pedido/[id]` da loja se atualiza sozinha até o código aparecer.

## Limites e pendências
- Só Pix. O cartão espera o gateway real (tokenização pelo script do provedor).
- A confirmação (simulação de pagamento, webhook e job que confere o estado real) é a fatia 4b.
- Conciliação: não há divergência possível com o falso além das provocadas em teste; a rotina de conciliação entra com o gateway real.
