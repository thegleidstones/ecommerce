# Etapa 5, fatia 6a: conciliação diária com o Asaas (API)

> Situação (18/12/2026): **feita**. Decisões e desvios do plano na seção "Conciliação (fatia 6a)" de `docs/decisoes/0008-integracoes-pagamentos.md` (fila própria `conciliacao` em vez da `tarefas`; a função de varredura não lê `integracoes_loja`; trava por loja e provedor).

## Context
A frente de pendências de pagamento (decidida em 18/12/2026) segue: 5a/5b feitas, agora a **6, conciliação diária**, depois a 7 (Turnstile). Hoje ficam sem tratamento: cobrança paga no Asaas depois da janela de 2 h da reconsulta; Pix pendente no Asaas de pedido expirado (sobra que segue pagável); cobrança duplicada com a nossa chave; estorno feito à mão no Asaas e chargeback (`aplicarEstorno` e `confirmarCobranca` só fazem log, `confirmacao-pagamento.service.ts`). O CHECK `pagamentos_estorno_coerente` ainda exige estorno do painel para `estornado` (M4 da 5a).

Decidido com o usuário em 18/12/2026: os **quatro casos** entram; a fatia se divide em **6a (contrato, banco, API, worker)** e **6b (painel: selos e avisos)**; a busca **lista as cobranças no Asaas por janela** (não consulta pagamento a pagamento); **janela de 30 dias**.

## Desenho (6a)

### Agendamento e varredura
- Nova tarefa na fila `tarefas` (`src/infra/filas/filas.ts`): `varrer-conciliacao` (scheduler BullMQ com `pattern` cron diário, `tz: America/Sao_Paulo`, padrão 04:00) e `conciliar-loja` (um job por loja, id `conciliar_<loja>_<dia>`, attempts 3 com espera exponencial). Registrada em `TarefasExpiracao` (renomear não; adicionar casos no `switch` e um `varrerConciliacao()`), ou num `TarefasConciliacao` irmão seguindo o mesmo padrão (preferir o irmão: arquivo já tem 185 linhas).
- Config por env (`src/config/configuracao.ts` + `.env.example`): `CONCILIACAO_LIGADA` (`sim`/`nao`, desligada nos e2e, que chamam direto), `CONCILIACAO_CRON` (padrão `0 4 * * *`), `CONCILIACAO_JANELA_DIAS` (30), `CONCILIACAO_MAX_PAGINAS` (50 páginas de 100 por loja e rodada).
- Função SECURITY DEFINER `lojas_a_conciliar(p_provedor text, p_limite int)` (dona `varredor_pedidos`, como `cobrancas_a_reconsultar` em `drizzle/0017`): lojas com integração do provedor (ativa ou não, como o `daLoja` do resolvedor) e algum pagamento dele nos últimos N dias. Método novo em `VarredorPedidos` (`src/infra/banco/varredor-pedidos.service.ts`).

### Provedor
- `ProvedorPagamento.listarCobrancas({ criadasDesde, offset, limite })` → `{ cobrancas: CobrancaConsultada[], temMais }` (`provedor-pagamento.ts`). Asaas: `GET /payments?dateCreated[ge]=…&offset&limit=100` com o mesmo `cobrancaSchema` e mapeamento (`statusDoAsaas`, `estornoEmAndamentoAsaas`); itens sem `externalReference` UUID são descartados (cobrança criada fora da plataforma). Falso: lista as cobranças em memória. Servidor falso do Asaas (`test/apoio/asaas-falso.ts`): listagem paginada com filtro de data e alavanca de chargeback (status `CHARGEBACK_REQUESTED`, depois volta a `RECEIVED` ou passa a `REFUNDED`).
- `StatusCobranca` ganha a distinção da contestação encerrada: manter `contestado` e deixar o desfecho para a comparação (ganha = voltou a `pago` depois de aberta; perdida = virou `estornado` com contestação aberta). Conferir na doc do Asaas os status depois da disputa e os filtros da listagem (`dateCreated[ge]`, `hasMore`); o que não estiver claro vira dúvida em `docs/integracoes/asaas.md`.

### Comparação por cobrança (`ConciliacaoPagamentosService`, novo, em `src/modules/pagamentos/`)
Para cada cobrança listada, na loja do job, localizar o pagamento por `(provedor, chave_idempotencia)` e conferir que a cobrança é da loja (`tenantId` da consultada, como em `confirmarCobranca`). Reaproveitar `ConfirmacaoPagamentoService`: extrair `aplicarConsultada(tenantId, nomeProvedor, consultada)` do miolo de `confirmarCobranca` (sem a consulta), usado pelo webhook, pela reconsulta e pela conciliação.

| Remoto | Local | Ação |
|---|---|---|
| pago | `pendente` | `aplicar` existente (aprovado, tardio, `sem_saldo` ou divergência). |
| pago | `cancelado`/`recusado` | Só log + contador (`pago_encerrado`): voltar a aprovado pode colidir com `pagamentos_pedido_vivo_key`. Risco aceito e registrado. |
| pendente, Pix, pedido expirado há mais de 2 h | `pendente` | `cancelarCobranca` (fora de transação) e, `cancelada`, pagamento `cancelado`; `ja_paga` segue a confirmação. |
| qualquer, chave local com `id_externo` nulo | — | Adota o id (só se for o único com a chave) e segue a tabela. |
| pendente, chave local com **outro** id (duplicata) | — | `cancelarCobranca` da sobra. Paga: log `duplicata_paga` + contador (fica para depois; não há onde gravar dois ids). |
| estornado | `aprovado`, sem estorno do painel | **Estorno externo**: status `estornado`, `estornado_fora_em = now()`, evento `pagamento.estornado` com `origem: 'provedor'`. Pedido continua `pago` (cancelar pedido pago fica fora da frente). |
| estornado | estorno `solicitado`/`falhou` | `aplicarEstorno` existente (conclui). |
| contestado | `aprovado` sem contestação | `contestacao = 'aberta'`, `contestacao_em`, evento `pagamento.contestado`. |
| pago | contestação `aberta` | `contestacao = 'ganha'`, evento `pagamento.contestacao_encerrada`. |
| estornado | contestação `aberta` | `contestacao = 'perdida'` e status `estornado` (mesmo evento, `desfecho: 'perdida'`). |
| chave sem pagamento nesta loja | — | Ignora (pode ser de outra loja da mesma conta). |

O webhook `PAYMENT_REFUNDED` e `PAYMENT_CHARGEBACK_REQUESTED` passam a usar os mesmos caminhos (hoje só log), então o efeito chega antes da rodada diária. Assinar `PAYMENT_CHARGEBACK_DISPUTE`/`PAYMENT_AWAITING_CHARGEBACK_REVERSAL` fica fora (exigiria refazer o webhook das contas; a rodada diária cobre).

Tudo por cobrança numa transação curta com `FOR UPDATE` no pagamento; chamadas ao provedor fora de transação. Trava por loja no Redis (`tenant:{loja}:conciliacao-trava`, TTL 30 min) contra dois jobs da mesma loja em réplicas. Log ao fim do job só com contagens por ação (sem ids externos em massa, sem dado pessoal).

### Banco (migração `0024_conciliacao`, skill `nova-tabela-multitenant` para a alteração)
- `pagamentos`: `estornado_fora_em` (instante), `contestacao` (`aberta`/`ganha`/`perdida`, CHECK), `contestacao_em`, `contestacao_encerrada_em`.
- CHECK `pagamentos_estorno_coerente`: `status <> 'estornado' or estorno_estado = 'concluido' or estornado_fora_em is not null or contestacao = 'perdida'`. Novo CHECK de coerência da contestação (datas junto com os estados; contestação só com `aprovado`/`estornado`).
- `GRANT UPDATE` ao `app` só nas colunas novas (e `status` já existente). Função `lojas_a_conciliar` com dono `varredor_pedidos`, `REVOKE ALL ... FROM PUBLIC`, `GRANT EXECUTE` ao `app`. Índice parcial para o filtro do painel da 6b (`contestacao = 'aberta' or estornado_fora_em is not null`). Matriz de privilégios atualizada.
- Schema Drizzle em `src/infra/banco/schema/pedidos.ts` e `pnpm --filter @ecommerce/api db:generate` (ajustar a SQL à mão para a função e os grants, como nas anteriores).

### Contrato (`packages/contratos`, contrato primeiro)
- `pagamentoPainelSchema`: `estornadoForaEm`, `contestacao` (`aberta|ganha|perdida|null`), `contestacaoEm`. Eventos novos `pagamento.contestado` e `pagamento.contestacao_encerrada`; `pagamento.estornado` ganha `origem` (`painel|provedor`). Skill `novo-evento-outbox` para os eventos (consumidor por ora só registra; e-mail ao lojista fica para depois).
- Leitura do detalhe do pedido no painel passa a preencher os campos (a tela vem na 6b).

### Documentação
- Plano em `docs/planos/etapa-5-fatia-6a-conciliacao.md` (cópia deste); seção "Conciliação (fatia 6a)" em `docs/decisoes/0008-integracoes-pagamentos.md`; atualizar `docs/planos/etapa-5-pagamentos-frete-fiscal.md` (6 dividida em 6a/6b) e as pendências de `docs/integracoes/asaas.md`. Dúvida jurídica/financeira (bloqueio cautelar de 72 h, responsabilidade do chargeback) segue registrada, não decidida no código.

## 6b (próxima, planejar quando chegar)
Selo "Contestado" e "Estornado no Asaas" na lista e no detalhe do pedido, aviso no topo, filtro na query string, no mesmo padrão da 5b.

## Ordem de implementação
1. Skill `docker-subir-etapa` (Postgres via Testcontainers, Redis).
2. Contrato (schemas e eventos) → typecheck aponta os ajustes.
3. Migração 0024 + schema Drizzle + função + matriz de privilégios.
4. `listarCobrancas` no adaptador Asaas, no falso e no servidor falso do Asaas.
5. Extrair `aplicarConsultada`; estorno externo e contestação em `ConfirmacaoPagamentoService` (webhook já se beneficia).
6. `ConciliacaoPagamentosService` + `TarefasConciliacao` + config + `VarredorPedidos.lojasAConciliar`.
7. Testes, revisão `seguranca-revisor`, docs, commit, `docker-parar-tudo`.

## Verificação
- Unitários (`pnpm --filter @ecommerce/api test`): listagem do Asaas (paginação, `temMais`, descarte sem `externalReference`, isolamento entre contas), cada linha da tabela de comparação, contrato.
- e2e (`pnpm --filter @ecommerce/api test:e2e`, com `REDIS_URL`): conciliação com o Asaas falso cobrindo pago tardio fora da janela de 2 h, Pix sobra apagada, duplicata pendente apagada, estorno externo, chargeback aberto → ganho e aberto → perdido, webhook de chargeback e de estorno externo, **isolamento entre lojas** (loja B com a mesma conta do Asaas não é afetada pela rodada da A; job com loja errada não lê nada), trava no Redis com duas chamadas simultâneas, CHECKs novos recusando estados incoerentes, migração 0024 em banco com dados.
- `pnpm turbo run lint typecheck test build --filter=...[origin/main]` e `pnpm format:check`.
- Revisão `seguranca-revisor` aprovada antes do commit (memória do projeto).
