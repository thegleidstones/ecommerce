# Etapa 4b, fatia 5: expiração das reservas e pagamento tardio

## Contexto
As fatias 1 a 4b da 4b estão feitas (último commit `15f3aa3`). Falta a fatia 5 de `docs/planos/etapa-4-loja-checkout.md`. Hoje a reserva de estoque **nunca expira**: o risco aceito na decisão 0006 diz que quem troca IP, carrinho e CPF prende o estoque de uma loja, e o checkout não pode abrir ao público antes disso. A revisão da 4b também deixou um achado médio pendente: se o webhook nunca chega, a cobrança fica paga no provedor e o pedido expira sem nenhum sinal.

Decidido com o usuário em 17/12/2026:
- **Escopo:** só expiração, pagamento tardio e reconsulta. A invalidação de `host:vitrine:<host>` / `host:sub:*` fica para quando existir a rota de suspensão ou troca de subdomínio no Master (hoje o Master só cadastra e ativa). Isso vira pendência na 0006.
- **Pagamento tardio:** reabrir com nova reserva (`expirado → pago`). Sem saldo, `pagamento.divergente` com motivo `sem_saldo`, para estorno manual.


## Desenho

### 1. Banco: migração `0017_expiracao_pedidos` (skill `nova-tabela-multitenant`, agente `postgres-especialista`)
- Índice entre lojas `pedidos_aguardando_expira_idx` em `pedidos (expira_em) WHERE status = 'aguardando_pagamento'`.
- Papel novo `varredor_pedidos` (NOLOGIN), dono de uma função `SECURITY DEFINER` `pedidos_a_expirar(p_limite int)` que devolve **só** `(tenant_id, pedido_id)` dos pedidos `aguardando_pagamento` com `expira_em <= now()`, em ordem de `expira_em`. Mais uma lista dos pagamentos `pendente` de pedidos expirados há até 24 h, para reconsultar (webhook perdido depois da expiração). Pode ser uma segunda função, `cobrancas_a_reconsultar(p_limite int)`.
- Concessões mínimas ao papel: `SELECT (id, tenant_id, status, expira_em)` em `pedidos` e as colunas necessárias de `pagamentos`, com políticas `FOR SELECT TO varredor_pedidos`. `EXECUTE` só para `app`. Seguir o padrão de `resolver_loja_por_host` (`drizzle/0010_vitrine_resolucao_host.sql`) e de `0002_loja_suspensa_bloqueada.sql` (o `GRANT/REVOKE CREATE ON SCHEMA` em volta do `ALTER FUNCTION ... OWNER`).
- Não usar o papel `sistema`: a regra de ESLint o restringe ao publicador do outbox.

### 2. Transições: `apps/api/src/modules/pedidos/transicoes-pedido.ts`
- Acrescentar `expirado → pago` (só esse; `cancelado` continua final, porque o cancelamento é deliberado).
- `efeitoNasReservas` passa a receber `de` e `para`: `expirado → pago` dá `'reservar_e_baixar'`.
- Em `PedidosService.transicionar` (`pedidos.service.ts`): nesse efeito, lê os itens do pedido em ordem de variação, chama `EstoqueService.criarReserva` com um novo `expiraEm` e `baixar` em seguida. Faltou saldo: lança `SemSaldoError` (já existe). Aproveitar e acrescentar `tenant_id` no filtro do `transicionar` (pendência da revisão 4b), recebendo a loja do contexto.
- Atualizar `transicoes-pedido.spec.ts`.

### 3. Confirmação reaproveitável: `apps/api/src/modules/pagamentos/`
- Extrair o núcleo de `ConfirmacaoPagamentoConsumidor` (a consulta, o teste de loja e de status, e o `aplicar`) para `ConfirmacaoPagamentoService.confirmarCobranca(tenantId, idExterno)`. O consumidor e a expiração passam a usá-lo.
- No `aplicar`, a chamada a `transicionar(..., 'pago')` roda dentro de um **savepoint** (`tx.transaction`) para a tentativa de reabrir:
  - `TransicaoInvalidaError` (cancelado): `pagamento.divergente` `pedido_encerrado`, como hoje.
  - `SemSaldoError` (expirado e sem estoque): desfaz o savepoint, deixa o pagamento `aprovado` e grava `pagamento.divergente` com motivo `sem_saldo`. Novo desfecho `divergente_sem_saldo`.
  - Com saldo: o pedido vai a `pago` com `pedido.pago` e `pagamento.aprovado`, como no caminho normal.
- `MotivoDivergencia` ganha `'sem_saldo'`.

### 4. Tarefa agendada no worker (agente `redis-filas`)
- Nova fila `tarefas` (em `infra/filas/filas.ts`) com um **job scheduler do BullMQ** (`upsertJobScheduler`, a cada `EXPIRACAO_INTERVALO_MS`, padrão 60 s). O scheduler garante uma ocorrência por intervalo com N workers (é o lock). Registrado só no worker.
- Job `varrer-expirados`: chama as funções do item 1 (papel `app`, fora do contexto de loja, só ids) e enfileira um job por pedido com `jobId` determinístico (`expirar:<pedidoId>`, `reconsultar:<pagamentoId>`) e dados `{ tenantId, pedidoId }`. Lote `EXPIRACAO_LOTE` (padrão 200).
- Job `expirar-pedido` (contexto da loja via `executarJobDaLoja`, em `infra/filas/job-da-loja.ts`), em `ExpiracaoPedidosService` (novo, em `modules/pedidos` ou `modules/pagamentos`; fica em pagamentos porque depende do provedor):
  1. Relê pedido e pagamento vivo. Se o pedido não está mais `aguardando_pagamento` ou `expira_em > now()`, não faz nada.
  2. Com pagamento `pendente` e `idExterno`: `confirmarCobranca` fora de transação. Pago: o pedido vai a `pago`, fim.
  3. Erro do provedor: lança e a fila repete. **Não expira sem saber**: a próxima varredura tenta de novo.
  4. Senão, numa transação: `transicionar(pedido, 'expirado')` (libera as reservas e grava `pedido.expirado`). O pagamento fica `pendente`, porque o Pix ainda pode ser pago e o caminho tardio cuida disso.
- Job `reconsultar-cobranca`: só `confirmarCobranca` (cai na reabertura do item 3).
- Configuração em `config/configuracao.ts`: `EXPIRACAO_LIGADA` (os e2e desligam e chamam direto, como `OUTBOX_PUBLICADOR`), `EXPIRACAO_INTERVALO_MS` e `EXPIRACAO_LOTE`. Atualizar `.env.example` e o compose.
- Registrar em `worker.module.ts`. Conferir que `CobrancaPedidoConsumidor` não cria cobrança para pedido já expirado (ele deve reler o status).

### 5. Contrato
Sem mudança de schema esperada (`StatusPedido` não muda). Se a página do pedido precisar mostrar "pago depois de expirar", confirmar com o TypeScript. Não está previsto.

## Testes (agente `qa-testes`)
- Unitário: transições (`expirado → pago` permitido, `cancelado → pago` não, efeito `reservar_e_baixar`).
- E2E em `apps/api/test/` (novo `pedidos/expiracao.e2e.spec.ts`):
  - Pedido vencido sem pagamento: expira, as reservas são liberadas, o saldo volta e há um `pedido.expirado`.
  - Vencido com a cobrança paga no provedor (webhook perdido): fica `pago`, não expira.
  - Provedor com erro: não expira.
  - Pedido no prazo: não é tocado.
  - Pagamento tardio com saldo: `expirado → pago`, nova reserva baixada, `pedido.pago`.
  - Pagamento tardio sem saldo: `pagamento.divergente` `sem_saldo`, saldo intacto, pedido segue `expirado`.
  - Pedido cancelado e pago: `pedido_encerrado`, como hoje.
  - Concorrência: dois `expirar-pedido` simultâneos (e expiração junto com confirmação) dão um único evento e um único desfecho.
  - Isolamento: a função devolve pedidos de várias lojas, mas o job só altera a loja do contexto; com o papel `app`, ela não expõe nada além dos ids; um job com `tenantId` trocado não acha o pedido.
- Rodar só o que mudou: `pnpm --filter @ecommerce/api test`, depois `test:e2e` com `REDIS_URL` e o Docker no ar.

## Fecho
- `seguranca-revisor` antes do commit (memória: rodar em toda fatia).
- Docs: seção "Fatia 5" na decisão 0006 (tabela tema → decisão → motivo). Remover o risco "Reserva sem expiração", dar como resolvido o médio "webhook que nunca chega" e mudar a pendência da invalidação de host para "com a rota de suspensão do Master". Marcar a fatia 5 como feita em `etapa-4-loja-checkout.md`.
- Fumaça com réplicas (`--scale api=2 --scale worker=2`): um pedido vencido expira uma única vez.
- Commit `Checkout (4b, fatia 5): expiração das reservas e pagamento tardio` na branch `gleidson`.

## Verificação
1. `pnpm turbo run lint typecheck test --filter=@ecommerce/api`.
2. `pnpm --filter @ecommerce/api db:migrate` num banco local e `test:e2e`.
3. Manual: com `EXPIRACAO_INTERVALO_MS` curto e um pedido com `expira_em` no passado (via seed ou SQL), confirmar pelo worker que vira `expirado` e que a página `/pedido/[id]` na loja mostra isso. Depois simular o pagamento tardio e ver o pedido voltar a `pago`.
