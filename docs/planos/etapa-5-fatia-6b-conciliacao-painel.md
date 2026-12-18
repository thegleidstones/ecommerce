# Etapa 5, fatia 6b: conciliação no painel (selos, aviso e filtro)

Data: 18/12/2026. Situação: **feita em 18/12/2026**. As regras da tela ficaram em `apps/painel/src/lib/conciliacao.ts` (irmão de `estornos.ts`). O teste do evento da contestação encerrada pela conclusão do estorno ficou em `asaas.e2e.spec.ts` (caso "revisão A1"), onde o fluxo já era exercitado; o `estorno.e2e.spec.ts` só foi rodado. Decisões na seção "Conciliação no painel (fatia 6b)" da `docs/decisoes/0008-integracoes-pagamentos.md`.

## Context
A 6a (commit 68b0cf9) grava no pagamento `estornado_fora_em` (estorno feito à mão no Asaas) e `contestacao` (`aberta`/`ganha`/`perdida`), e o detalhe do pedido já devolve `estornadoForaEm`, `contestacao` e `contestacaoEm` (`packages/contratos/src/pedidos/painel.ts`). O painel ainda não mostra nada disso: o lojista não sabe que houve chargeback (precisa mandar a defesa no Asaas) nem que o dinheiro de um pedido pago voltou ao comprador. A 6b fecha isso no padrão da 5b e acerta a pendência baixa da 6a (a conclusão do estorno que encerra uma contestação como `perdida` não grava o evento nem a auditoria).

Decisão (sem coluna nova): a **faixa** no topo da lista conta só as **contestações abertas** (pedem ação e somem quando a contestação se encerra). "Estornado no Asaas" aparece como **selo** e entra no **filtro**, mas não na faixa (não é ação pendente e ficaria para sempre). Registrar na 0008.

## 1. Contrato (contrato primeiro), `packages/contratos/src/pedidos/painel.ts`
- `listarPedidosConsultaSchema`: `problemaPagamento: 'true'|'false'` (mesma forma do `aDevolver`) = contestação aberta **ou** estornado por fora; `contestacaoAberta: 'true'|'false'` só para a contagem da faixa.
- `pedidoResumoPainelSchema`: `contestacaoAberta: boolean`, `estornadoFora: boolean`.
- Testes em `painel.spec.ts`.

## 2. API, `apps/api/src/modules/pedidos-painel/pedidos-painel.service.ts`
- Predicados SQL no padrão de `A_DEVOLVER`: `CONTESTACAO_ABERTA` e `ESTORNADO_FORA` (`exists ... pagamentos g where g.tenant_id = p.tenant_id and g.pedido_id = p.id and ...`); `PROBLEMA_PAGAMENTO` com o mesmo predicado do índice parcial `pagamentos_conciliacao_aviso_idx` (0024), que já cobre `(tenant_id, pedido_id)`.
- Filtros na listagem e colunas novas no resumo; o detalhe calcula as duas flags a partir de `pagamentosPainel`.
- Pendência da 6a: em `apps/api/src/modules/pagamentos/estorno-pagamento.ts` (`concluirEstorno`), quando havia contestação `aberta`, gravar `pagamento.contestacao_encerrada` (`desfecho: 'perdida'`) e a auditoria da contestação na mesma transação, reaproveitando o formato de `encerrarContestacao` em `confirmacao-pagamento.service.ts` (`returning` com a contestação anterior para saber se encerrou).
- e2e: em `apps/api/test/pagamentos/asaas.e2e.spec.ts` (onde estão os casos da 6a), conferir os filtros e as flags da lista com contestação aberta, ganha e estorno externo; **isolamento**: o filtro da loja A não traz pedidos da B. Em `estorno.e2e.spec.ts`, o evento da contestação encerrada pela conclusão do estorno.

## 3. Regras da tela, `apps/painel/src/lib/estornos.ts` (ou `lib/conciliacao.ts` irmão) + spec
- `ROTULO_CONTESTACAO`: aberta "Contestado pelo comprador", ganha "Contestação ganha", perdida "Contestação perdida"; classes (`etiqueta-alerta` aberta/perdida, `etiqueta-sucesso` ganha).
- Selo "Estornado no provedor" (o contrato não traz o nome do provedor, então o texto é genérico).
- Textos de orientação: contestação aberta → "O comprador contestou a compra no cartão. Envie a defesa pela sua conta do provedor dentro do prazo dele."; estornado por fora → "O dinheiro voltou ao comprador por fora do painel. O pedido continua pago: decida se ainda vai enviar."

## 4. Lista, `apps/painel/src/app/(painel)/pedidos/lista-pedidos.tsx`
- `SeloStatus` ganha os selos "Contestado" e "Estornado no provedor".
- Checkbox "Só com problema no pagamento" (`problemaPagamento=true`; entra em `lerConsulta`, `chave`, `filtrando`, `limpar`, texto de vazio).
- Segunda contagem ao montar (`contestacaoAberta=true&porPagina=1`, falha não quebra), faixa "N pedido(s) contestado(s) pelo comprador" com botão que liga o filtro. Com as duas faixas, a de devolução vem primeiro.

## 5. Detalhe, `apps/painel/src/app/(painel)/pedidos/detalhe/detalhe-pedido.tsx`
- Aviso no topo com contestação aberta (alerta) e com estorno por fora (alerta, texto de orientação).
- `CartaoPagamento`: selo da contestação e do estorno por fora no `integracao-topo` (também quando não há divergência); `dt` "Contestado em" e "Estornado no provedor em".
- Botão de devolver já some com contestação aberta (`estornavel: false` da API); sem mudança.

## 6. Documentação
- `docs/planos/etapa-5-fatia-6b-conciliacao-painel.md` (cópia deste, situação ao fim); item no plano geral `etapa-5-pagamentos-frete-fiscal.md` (próxima: 7, Turnstile).
- Seção "Conciliação no painel (fatia 6b)" na `docs/decisoes/0008-integracoes-pagamentos.md`; riscar a pendência baixa da segunda revisão da 6a.

## Ordem
1. Skill `docker-subir-etapa` (Testcontainers + Redis).
2. Contrato → API (filtros, flags, evento no `concluirEstorno`) → e2e.
3. `lib` + spec → lista → detalhe.
4. Verificação, `seguranca-revisor`, commit "Pagamentos (5, fatia 6b): conciliação no painel", `docker-parar-tudo`.

## Verificação
- `pnpm --filter @ecommerce/contratos test`, `pnpm --filter @ecommerce/api test`, `test:e2e` só de `test/pagamentos/asaas.e2e.spec.ts` e `estorno.e2e.spec.ts` (com `REDIS_URL`), `pnpm --filter @ecommerce/painel test`.
- `pnpm turbo run lint typecheck build --filter=...[origin/main]` e `pnpm format:check`.
- Navegador (painel 3001 + API 3000, semente): na Aurora, marcar pelo banco local um pagamento aprovado com `contestacao='aberta'` e outro com `estornado_fora_em` (como `migrador`, respeitando os CHECKs). Conferir faixa, selos, filtro, avisos e cartões no detalhe; screenshot da lista e do detalhe, também a 375 px.
