# Fatia 3a da 4b: checkout rápido na API (plano)

Data: 16/12/2026. Situação: **Implementada**, com as duas rodadas do `seguranca-revisor` aplicadas (a segunda trouxe `ja_finalizado`, as chaves de limite por loja e o frete falso recusado em produção). As decisões estão em `docs/decisoes/0006-checkout-pedidos.md`.

## Contexto
As fatias 1 (publicador do outbox) e 2 (pedidos e reservas) estão commitadas. A fatia 3 do plano (`docs/planos/etapa-4-loja-checkout.md`, seção 4b) é grande e foi dividida:
- **3a (este plano):** só a API. Rota de checkout com idempotência, releitura do carrinho e dos preços, frete fixo falso, limites e leitura do pedido ligada ao carrinho. Também fecha as pendências da 0006 marcadas "Fatia 3".
- **3b (sessão seguinte):** a página `/checkout` da loja, com layout próprio, CSP estrita e teste do cabeçalho, mais o lugar reservado para o Turnstile.
- **Vai para a fatia 4:** o consumidor de `pedido.criado`, porque depende do adaptador de pagamento falso. Até lá o pedido fica `aguardando_pagamento`.

Decidido em 16/12/2026: a página manda `totalEsperadoCentavos`. Se o total relido do banco for diferente, a API responde 409 `total_alterado`. O valor só serve para conferir: o que vale é sempre o preço do banco.

## Contrato (`packages/contratos/src/pedidos/checkout.ts`)
- `checkoutEntradaSchema` ganha `totalEsperadoCentavos` (int ≥ 0).
- Novos schemas:
  - `cotacaoFreteEntradaSchema` (`{ cep }`) e `cotacaoFreteRespostaSchema` (`{ opcoes: [{ id, nome, prazoDias, valorCentavos }] }`).
  - `checkoutConflitoSchema`, com `motivo` igual a `sem_saldo` (com `variacaoIds`), `total_alterado` (com `totalCentavos` atual) ou `carrinho_vazio`.
- Testes em `pedidos.spec.ts`.

## Banco (skill `nova-tabela-multitenant`, para alterar uma tabela)
- Migração `0015`: `pedidos.carrinho_resumo text not null` com CHECK hex de 64 e índice `(tenant_id, carrinho_resumo)`. A tabela ainda não tem dados reais. Não precisa de grant novo, porque o INSERT já vale para a tabela inteira.
- `hash_corpo` passa a ser HMAC. A coluna e o CHECK continuam iguais; muda só o comentário no schema.
- Gerar com `db:generate` e conferir o snapshot.

## API
- **Chaves:** novas subchaves HKDF de `CHAVE_HMAC`, `checkout-corpo` e `checkout-carrinho`, no padrão de `subchave()` em `infra/auth/limites.service.ts`. Extrair essa função para um utilitário comum, em vez de duplicar.
  - `hashCorpo` = HMAC(corpo normalizado, isto é, a saída do Zod em JSON com chaves ordenadas, mais o resumo do carrinho). Assim, a mesma chave com outro carrinho também dá 422.
  - `carrinhoResumo` = HMAC(token).
- **Frete:**
  - Interface `ProvedorFrete` com `cotar(cep, itens)`.
  - `FreteFixoFalso` com valor fixo da configuração (`FRETE_FIXO_CENTAVOS`, padrão 2000), em `modules/frete/`.
  - Rota `POST /vitrine/frete/cotacao`. O checkout usa a mesma cotação, relida no servidor.
- **`CarrinhoService`:** ganha `itensParaCheckout(tx, token)`, que devolve linhas com preço efetivo, nome, SKU, descrição da variação ("Azul / M") e `vendavel`, lidas na transação do checkout sob RLS. Ganha também `apagar(token)`, chamado depois do COMMIT.
- **`CheckoutController`** (`POST /vitrine/checkout`, `@AcessoVitrine`, `Idempotency-Key` validada por `chaveIdempotenciaSchema`, exige o token do carrinho) e **`CheckoutService`** no módulo vitrine, que passa a importar `PedidosModule`:
  1. Limites:
     - por IP e loja: `porIp('vitrine-checkout-<tenant>')`, teto de 10 em 15 min;
     - por CPF: `porValor('vitrine-checkout-cpf-<tenant>')`, teto de 5;
     - por carrinho;
     - sem IP: só o teto por carrinho e CPF, como já acontece no carrinho.
  2. Pedido já existente com a mesma chave na loja: se `hash_corpo` confere, devolve 200 com o mesmo pedido; se não confere, 422. Antes de abrir a transação.
  3. Abre uma transação e lê os itens. Carrinho vazio dá 409 `carrinho_vazio`. Item não vendável (produto ou variação inativa) dá 409 `sem_saldo` com a variação: o pedido nunca tira itens em silêncio.
  4. Calcula o frete e o total. Se o total for diferente de `totalEsperadoCentavos`, 409 `total_alterado`.
  5. `PedidosService.criar` com `carrinhoResumo`. Se der `SemSaldoError`, 409 `sem_saldo`. Se o banco recusar por chave única (`pedidos_tenant_chave_key`, concorrência), desfaz, relê e volta ao passo 2.
  6. Depois do COMMIT, apaga o carrinho e responde 201 com `pedidoRespostaSchema`, com `Cache-Control: no-store`.
- **`GET /vitrine/pedidos/:id`:** lê só se `carrinho_resumo` do pedido for igual ao HMAC do token assinado. Caso contrário, dá o mesmo 404 de pedido inexistente. Serve à página do pedido (3b e 4).
- **`PedidosService.criar`:** recebe `carrinhoResumo`. Novo `buscarPorChave(tx, chave)` devolve hash e resposta.
- **Logs:** nenhum corpo de checkout no log. Conferir se o `redact` cobre `cliente.*` e `endereco.*` no corpo da requisição.

## Testes
- e2e `test/vitrine/checkout.e2e.spec.ts`, no padrão de `test/vitrine/carrinho.e2e.spec.ts` (assinatura da vitrine) e de `test/pedidos/pedidos.e2e.spec.ts`:
  - caminho feliz: pedido, reservas, `pedido.criado` no outbox e carrinho apagado;
  - mesma chave 5× em paralelo → 1 pedido e a mesma resposta;
  - mesma chave com outro corpo ou outro carrinho → 422;
  - saldo 1 e 10 checkouts simultâneos (carrinhos distintos) → exatamente 1 pedido e os outros 409 `sem_saldo`;
  - `total_alterado` quando o preço muda; carrinho vazio → 409; limites → 429;
  - `GET /vitrine/pedidos/:id` com outro carrinho → 404; pedido de outra loja → 404 (isolamento).
- Unitários: normalização e HMAC do corpo, e o frete falso.

## Documentação
- Plano da etapa 4: registrar a divisão 3a/3b, o consumidor movido para a fatia 4 e o que foi feito na 3a.
- Decisão 0006: tabela da "Fatia 3" (hash em HMAC, `carrinho_resumo`, total esperado, frete falso, limites). Tirar das pendências o que foi resolvido.

## Verificação
- `pnpm --filter @ecommerce/contratos test`, `pnpm --filter @ecommerce/api lint typecheck test`.
- `pnpm --filter @ecommerce/api test:e2e` (checkout, pedidos, isolamento), com Docker e `REDIS_URL`.
- `seguranca-revisor` sobre a fatia antes do commit, conforme a memória. Corrigir os achados médios ou acima e registrar os baixos na 0006.
- Commit "Checkout (4b, fatia 3a): rota de checkout na API".
