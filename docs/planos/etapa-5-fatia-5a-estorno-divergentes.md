# Etapa 5, fatia 5a: estorno de pagamentos divergentes (contrato, banco e API)

Data: 18/12/2026. Situação: **feita em 18/12/2026**. Plano geral: `etapa-5-pagamentos-frete-fiscal.md` (item 7). Decisão: `docs/decisoes/0008-integracoes-pagamentos.md` (seção "Estorno de divergentes").

## Contexto
Quando o dinheiro entra e o pedido não pode ser pago (valor diferente, pedido cancelado, ou pago depois de expirar sem estoque para reservar de novo), `ConfirmacaoPagamentoService` só gravava `pagamento.divergente` no outbox. Ninguém consumia o evento, o lojista não via nada e o comprador ficava sem o dinheiro e sem o pedido. Esta fatia marca a divergência no pagamento e deixa o dono devolver o dinheiro pela API. A tela fica para a 5b.

## Decisões
- **Divergência no pagamento**: colunas `divergencia` (`valor`, `pedido_encerrado`, `sem_saldo`) e `divergente_em`, gravadas na mesma transação do evento. No caso `valor`, o pagamento passa de `pendente` a `aprovado` (o dinheiro entrou): `aprovado` continua no índice `pagamentos_pedido_vivo_key` como `pendente`, a expiração só confirma pagamentos pendentes e a reconsulta só olha pendentes, então nada mais o trata como cobrança aberta. CHECK: divergência só com pagamento `aprovado` ou `estornado`.
- **Estorno total**, sempre o valor que o provedor recebeu (sem estorno parcial). Estados `solicitado`, `concluido`, `falhou` em `estorno_estado`; `estornado` exige `concluido`.
- **Só o dono** (`pagamentos.estornar`, o mesmo critério de `integracoes.gerir`).
- **Fluxo**: a rota trava o pagamento, confere se é estornável e grava `solicitado` mais `pagamento.estorno_solicitado` (só ids) e a auditoria, numa transação. O consumidor no worker chama `estornar` fora de transação e consulta a cobrança: já estornada conclui (`pagamento.estornado`); em andamento espera o webhook `PAYMENT_REFUNDED` ou a reconsulta; erro não repetível vira `falhou` com o código normalizado (o dono pode tentar de novo); erro repetível volta à fila.
- **Idempotência**: o Asaas não tem chave de idempotência no estorno. O adaptador consulta antes e não chama de novo se a cobrança já está `REFUNDED`, `REFUND_REQUESTED`, `REFUND_IN_PROGRESS` ou tem estorno vivo na lista `refunds`. Tentar de novo depois de `falhou` é seguro pelo mesmo motivo.
- **Rede de segurança**: a varredura da expiração também enfileira os estornos `solicitado` há mais de 15 min (até 7 dias), uma reconsulta por janela de 30 min. Estornada: conclui. Paga sem estorno em andamento: `falhou` com `estorno_nao_confirmado` (o dono tenta de novo). Depois de 7 dias, fica para a conciliação (fatia 6).
- Chargeback e estorno feito à mão no Asaas, sem estorno solicitado aqui: só log por enquanto (conciliação).
- Divergências anteriores à migração não são preenchidas (não há produção ainda).
- Chargeback (`CHARGEBACK_*`) vira o status normalizado `contestado`, separado de `estornado` (revisão de segurança, I1).
- Concorrência: o evento leva a marca do pedido de estorno (`estorno_solicitado_em`), e a chamada ao provedor roda com uma trava por pagamento no Redis, com a loja na chave (revisão, I3).

## O que entrou
- **Contrato**: `MOTIVOS_DIVERGENCIA`, `ESTADOS_ESTORNO`; `pagamentoPainelSchema` com `id`, `divergencia`, `estorno` e `estornavel`; `aDevolver` no resumo e no filtro da lista; `estornoConflitoSchema`; permissão `pagamentos.estornar` só do dono.
- **Banco** (`0022_estorno_divergentes`): colunas, CHECKs de coerência, índices parciais `pagamentos_a_devolver_idx` e `pagamentos_estorno_solicitado_idx`, `GRANT UPDATE` só nas colunas novas, `cobrancas_falsas` aceita `estornado`, função `estornos_a_reconsultar` (dona `varredor_pedidos`). Matriz de privilégios atualizada.
- **API**: `EstornoPagamentoService` (solicitar, processar, reconsultar), `EstornoPagamentoConsumidor`, `concluirEstorno` compartilhado com a confirmação, tarefa `reconsultar-estorno` na varredura, rota `POST /painel/pedidos/:id/pagamentos/:pagamentoId/estornar`, `estornar` no Asaas (`POST /payments/{id}/refund`) e no falso.
- **Testes**: unitários do adaptador e do mapa de status (servidor falso com `/refund` e alavancas de recusa e resposta perdida), contrato, e2e `test/pagamentos/estorno.e2e.spec.ts` (falso: sem saldo, valor, não divergente, fluxo, 403, 404, isolamento, falha e nova tentativa, confirmação, reconsulta, marca e trava) e o bloco de estorno em `asaas.e2e.spec.ts` (webhook `PAYMENT_REFUNDED`, 400 e Asaas fora do ar).

## Verificação
Ver o ciclo de trabalho no plano da etapa: testes unitários do adaptador e do contrato, e2e do fluxo completo, isolamento e permissões, revisão de segurança antes do commit.
