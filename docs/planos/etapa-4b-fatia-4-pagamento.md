# Fatia 4 da 4b: pagamento Pix (adaptador falso) e confirmação (plano)

Data: 17/12/2026. Situação: **4a implementada** (17/12/2026); 4b planejada. Decisões em `docs/decisoes/0006-checkout-pedidos.md`.

## Contexto
As fatias 1, 2, 3a e 3b estão commitadas (último commit `8bf270e`). Hoje o pedido nasce `aguardando_pagamento` e para aí: não há cobrança, webhook nem confirmação. A fatia 4 (`docs/planos/etapa-4-loja-checkout.md:223`) liga o pagamento. Ela é grande, então se divide como a 3:
- **4a: cobrança Pix.** Interface `ProvedorPagamento`, o adaptador falso, o consumidor de `pedido.criado` (que veio da 3a) e as instruções do Pix na página do pedido.
- **4b: confirmação.** Rota de simulação, webhook assinado, job de confirmação que confere o estado real, pedido `pago` e o desfecho do pagamento que chega com o pedido já encerrado.

Decidido em 17/12/2026: **só Pix nesta fatia.** O cartão espera o gateway real, porque a tokenização vem do script do provedor e muda a CSP do checkout. Cada parte tem commit próprio e passa pelo `seguranca-revisor` antes do commit (memória).

---

## 4a: cobrança Pix

### Contrato (`packages/contratos/src/pedidos/`)
- `pagamentoPedidoSchema` = `{ status, pixCopiaCola: string | null, expiraEm }`, sem id externo nem dado pessoal. `pedidoRespostaSchema` ganha `pagamento: pagamentoPedidoSchema | null`.
- `checkoutConflitoSchema` ganha o motivo `metodo_indisponivel`. Fica o enum `pix | cartao`, porque o banco e a validade da reserva já preveem o cartão.
- Testes em `pedidos.spec.ts`.

### Banco (skill `nova-tabela-multitenant`)
- Migração `0016_pagamentos_pix`:
  - `pagamentos` ganha `pix_copia_cola text` e `expira_em timestamptz`, ambas nulas. O `GRANT UPDATE` passa a cobrir as duas.
  - Índice único parcial `(tenant_id, pedido_id) where status in ('pendente','aprovado')`: no máximo uma cobrança viva por pedido, mesmo com duas réplicas.
  - Nova tabela `cobrancas_falsas`: é o estado do "provedor" falso, numa tabela por causa das réplicas. Colunas: `tenant_id`, `id_externo`, `chave_idempotencia` (única por loja), `valor_centavos`, `status` (`pendente`/`pago`), `pix_copia_cola` e `pago_em`. Tem RLS forçado, só o papel `app` tem acesso, e `UPDATE` só em `status` e `pago_em`.
- Entra na matriz de `test/isolamento/banco.e2e.spec.ts`. Gerar com `db:generate` e conferir o snapshot.

### API
- **`modules/pagamentos/provedor-pagamento.ts`**: token `PROVEDOR_PAGAMENTO` e a interface:
  - `criarCobranca({ chaveIdempotencia, valorCentavos, metodo: 'pix', expiraEm })` devolve `{ idExterno, status, pixCopiaCola }`;
  - `consultarCobranca(idExterno)` devolve o estado real: status, valor e referência da loja;
  - `validarWebhook(cabecalhos, corpoBruto)` devolve o evento normalizado ou null;
  - `estornar` fica declarado e sem uso.
  - Os erros são normalizados em `ErroProvedorPagamento { codigo, mensagem, repetivel }`.
- **`ProvedorPagamentoFalso`**: grava e lê `cobrancas_falsas` na transação da loja. A mesma chave devolve a mesma cobrança. O copia e cola é fictício e claramente marcado como teste.
- **`PagamentosModule`**: escolhe o adaptador como o `FreteModule` (`modules/frete/frete.module.ts`).
  - `PROVEDOR_PAGAMENTO: z.enum(['falso'])` entra em `config/configuracao.ts`.
  - Em produção, o falso é recusado sem `PERMITIR_ADAPTADORES_FALSOS=sim`, no mesmo bloco do frete e do verificador.
- **`CobrancaPedidoConsumidor`** (`pedido.criado`, registrado em `worker.module.ts`), idempotente e guardado pelo estado:
  1. Numa transação, relê o pedido sob RLS. Se não está `aguardando_pagamento` ou já tem cobrança viva com `id_externo`, não faz nada. Senão, insere o `pagamento` `pendente` (ou reaproveita o existente) com a chave determinística UUIDv5(pedidoId, `cobranca-1`). Concorrência no índice parcial: relê.
  2. Fora da transação, chama `criarCobranca`. Chamada a terceiro nunca acontece com a transação aberta; o timeout e as repetições ficam com a fila `eventos`.
  3. Em nova transação, grava `id_externo`, `pix_copia_cola`, `expira_em` (a do pedido) e o evento `pagamento.criado` (só ids e valor).
  4. Erro com `repetivel=false` vira `UnrecoverableError`, e o caso vai para `eventos-problema`.
- **`CheckoutService`**: `cartao` responde 409 `metodo_indisponivel` antes de abrir a transação.
- **`PedidosService.resposta`**: inclui a cobrança viva mais recente do pedido.

### Loja
- O formulário (`formulario-compra.tsx`, `page.tsx`) oferece só o Pix. `interpretarCheckout` (`lib/checkout.ts`) trata `metodo_indisponivel` com um aviso.
- `/pedido/[id]`:
  - Com `pagamento.pixCopiaCola`, mostra o código num `<textarea readonly>` com o prazo. Não há botão de copiar, porque ele exigiria JS.
  - Enquanto o pedido está `aguardando_pagamento` sem código, ou aguardando confirmação, usa `<meta http-equiv="refresh" content="5">`. Isso respeita a CSP, que fica sem mudança.
  - Nada de dado pessoal na página: o Pix não é dado do comprador.

### Testes (4a)
- **Unitários**: adaptador falso (a mesma chave dá a mesma cobrança), configuração (o falso é recusado em produção) e `interpretarCheckout` com `metodo_indisponivel`.
- **e2e `test/pagamentos/cobranca.e2e.spec.ts`**:
  - checkout seguido de `publicarLote()` e do consumidor gera um `pagamento` com Pix e o evento `pagamento.criado`;
  - o evento entregue duas vezes, ou em dois workers em paralelo, gera uma única cobrança;
  - pedido expirado ou cancelado não gera cobrança;
  - `GET /vitrine/pedidos/:id` traz o `pagamento`;
  - checkout com `cartao` dá 409;
  - isolamento: o consumidor com a loja A não enxerga a cobrança da loja B.
- **Fumaça da loja**: a página do pedido mostra o copia e cola depois do worker.

Commit: "Checkout (4b, fatia 4a): cobrança Pix com adaptador falso".

---

## 4b: confirmação

### API
- **Simulação**: `POST /vitrine/pedidos/:id/simular-pagamento`, com `@AcessoVitrine`, a mesma checagem de `carrinho_resumo` da leitura e um limite por IP. Ela marca a cobrança falsa como paga e envia o webhook assinado para a própria rota pública da API, pela fila e não na requisição.
  - **Registrar na 0006**: a rota só existe com `PROVEDOR_PAGAMENTO=falso`, o que em produção já exige `PERMITIR_ADAPTADORES_FALSOS`, porque a fumaça com réplicas precisa dela. Testes:
    - com `NODE_ENV=production` sem a liberação, a rota não sobe;
    - com outro provedor, ela devolve 404.
- **Webhook**: `POST /webhooks/pagamentos/falso/:tenantId`, no endereço público, com `@Publica` e fora de `/vitrine`.
  - Usa o corpo bruto (o Fastify guarda o raw só nessa rota) e uma assinatura HMAC com a subchave HKDF `pagamento-falso-webhook` (`infra/auth/subchave.ts`), comparada em tempo constante, com carimbo de tempo e janela.
  - O `tenantId` do caminho só abre o contexto; nada é confiado sem a consulta ao provedor.
  - Grava em `webhooks_recebidos` (repetido: `ON CONFLICT DO NOTHING` e 200), enfileira a confirmação e responde 200. Assinatura inválida dá 401, sem gravar nada.
  - O corpo bruto não vai para log. Grava-se só o necessário, como já está pendente na 0006 (retenção).
- **Fila `pagamentos-confirmacao`** (só no worker, com `jobId` = provedor + evento externo e a loja nos dados):
  - O job chama `consultarCobranca`. Ele só confirma se o status é pago, o valor bate com `pagamentos.valor_centavos` e com o total do pedido, a loja confere e o `id_externo` é o da cobrança viva.
  - Na mesma transação: `pagamento` passa a `aprovado`, `PedidosService.transicionar(..., 'pago')` (baixa das reservas e `pedido.pago`) e o evento `pagamento.aprovado`.
  - Valor divergente: o pedido não vira pago, e a divergência vai para log (só ids) e para a pendência de conciliação.
  - **Pagamento tardio**: pedido já `expirado` ou `cancelado` (`TransicaoInvalidaError`) é desfecho e não falha. O `pagamento` passa a `aprovado`, e uma divergência para estorno manual fica registrada. A reabertura com nova reserva entra na fatia 5, junto com a expiração.
  - `pago` de novo não faz nada (o `transicionar` devolve false).

### Loja
- `/pedido/[id]` ganha o botão "Simular pagamento (teste)", que é um formulário com Server Action, só quando a API informa a simulação disponível. O status `pago` aparece pelo refresh.

### Testes (4b)
- **e2e `test/pagamentos/confirmacao.e2e.spec.ts`**:
  - simular seguido do webhook e do job deixa o pedido `pago`, as reservas `baixada` e `pedido.pago` no outbox;
  - o webhook repetido 5 vezes, inclusive em paralelo, gera uma única confirmação;
  - assinatura inválida dá 401;
  - valor divergente no provedor deixa o pedido sem pagar;
  - pagamento de pedido expirado gera divergência sem repetição;
  - isolamento: webhook com o `tenantId` da loja B para uma cobrança da A não confirma nada;
  - a simulação é recusada nas condições de produção.
- **Fumaça com réplicas**: checkout, Pix, simular e `pago` na página.

Commit: "Checkout (4b, fatia 4b): webhook e confirmação do pagamento".

---

## Documentação
- Plano da etapa 4: divisão 4a/4b, só Pix, o que foi feito.
- Decisão 0006:
  - seções "Fatia 4a" e "Fatia 4b";
  - exceção da simulação com a liberação dos falsos;
  - tirar das pendências "Fatia de pagamento";
  - nova pendência: cartão com o gateway real (tokenização e CSP).
- `docs/integracoes/pagamento-falso.md` (skill passo 10): como funciona, assinatura e limites.

## Verificação
- `pnpm --filter @ecommerce/contratos test`.
- `pnpm turbo run lint typecheck test --filter=...[origin/main]`.
- `pnpm --filter @ecommerce/api test:e2e`, com Docker e `REDIS_URL` (pagamentos, pedidos, checkout, isolamento).
- Compose com `--scale api=2 --scale worker=2 --scale loja=2` e as fumaças da API e da loja.
- `seguranca-revisor` em cada parte antes do commit: corrigir os achados médios ou acima e registrar os baixos na 0006.
- Commits em `gleidson`, sem push.
