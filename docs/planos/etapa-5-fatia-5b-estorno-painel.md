# Etapa 5, fatia 5b: estorno de divergentes no painel

Data: 18/12/2026. Situação: **feita em 18/12/2026**. Plano geral: `etapa-5-pagamentos-frete-fiscal.md` (item 7). Decisão: `docs/decisoes/0008-integracoes-pagamentos.md` (seção "Estorno no painel").

## Contexto
A 5a marca a divergência no pagamento (`divergencia`, `estorno`, `estornavel` no detalhe; `aDevolver` no resumo e filtro) e criou a rota `POST /painel/pedidos/:id/pagamentos/:pagamentoId/estornar` (só o dono). O painel ainda não mostra nada disso: o lojista não sabe que há dinheiro a devolver (pendência B4) e o dono não tem botão para estornar. Além disso, no caso `valor` o valor que o comprador pagou só existe no evento `pagamento.divergente` (pendência M1). Decidido com o usuário em 18/12/2026: a 5b guarda e mostra o valor recebido, e o aviso fica na lista de pedidos (sem contador no menu).

## 1. Valor recebido (contrato, banco, API) — skill `novo-campo-ponta-a-ponta`
- **Banco** (`0023_valor_recebido_divergencia`, via `db:generate` + SQL à mão como na 0022): coluna `pagamentos.valor_recebido_centavos integer` em `apps/api/src/infra/banco/schema/pedidos.ts`; CHECK `(divergencia is null) = (valor_recebido_centavos is null) and (valor_recebido_centavos is null or valor_recebido_centavos >= 0)`; `GRANT UPDATE (valor_recebido_centavos) ON pagamentos TO app`. Antes do CHECK, o SQL preenche divergências já gravadas (só em bancos locais e de teste) com `valor_centavos`, aproximação documentada no comentário da migração (exata em `pedido_encerrado` e `sem_saldo`).
- **Matriz de privilégios**: atualizar `apps/api/test/isolamento/banco.e2e.spec.ts`.
- **Confirmação**: `ConfirmacaoPagamentoService.divergente` (`apps/api/src/modules/pagamentos/confirmacao-pagamento.service.ts:262`) grava `valorRecebidoCentavos: coalesce(..., valorPagoCentavos)` junto com a divergência (a primeira fica, como as outras colunas).
- **Contrato** (`packages/contratos/src/pedidos/painel.ts`): `pagamentoPainelSchema.valorRecebidoCentavos: z.int().min(0).nullable()` (só com divergência) + teste em `painel.spec.ts`.
- **API**: incluir a coluna em `COLUNAS_PAGAMENTO` e em `paraPagamentosPainel` (`apps/api/src/modules/pedidos-painel/pedidos-painel.service.ts`), que serve detalhe e resposta 202 do estorno.
- **e2e**: em `apps/api/test/pagamentos/estorno.e2e.spec.ts`, conferir `valorRecebidoCentavos` no caso `valor` (diferente de `valorCentavos`) e no `sem_saldo`/`pedido_encerrado` (igual).

## 2. Regras da tela — novo `apps/painel/src/lib/estornos.ts` (+ `estornos.spec.ts`)
Funções puras, no padrão de `lib/integracoes.ts`:
- `estornarPagamento(api, pedidoId, pagamentoId)` → `api.requisitar(..., pagamentoPainelSchema, { metodo: 'POST' })`.
- `ROTULO_DIVERGENCIA`: `valor` "Valor pago diferente do cobrado", `pedido_encerrado` "Pago depois que o pedido foi encerrado", `sem_saldo` "Pago depois de expirar, sem estoque para reservar de novo".
- `situacaoDevolucao(pagamento)`: `a_devolver` | `devolvendo` | `devolvido` | `falhou` | `null`.
- `mensagemErroEstorno(codigo)`: mapa dos códigos normalizados conhecidos (`estorno_recusado`, `nao_estornavel`, `cobranca_inexistente`, `credenciais_invalidas`, `provedor_indisponivel`, `estorno_nao_confirmado`) (`saldo_insuficiente` não existe no adaptador: cai no texto genérico com o código) com fallback "Falha ao devolver (código X)"; o texto do provedor nunca aparece.
- `mensagemConflitoEstorno(corpo)` com `estornoConflitoSchema` (`nao_estornavel`, `estorno_em_andamento`) e fallback.
- `estornoTerminou(antes, agora)`: saiu de `solicitado`.

## 3. Detalhe do pedido — `apps/painel/src/app/(painel)/pedidos/detalhe/detalhe-pedido.tsx`
- Com `pedido.aDevolver`: `<Aviso tipo="alerta">` no topo: "O comprador pagou e o pedido não pôde ser pago. O dinheiro precisa voltar." (+ "Só o dono da loja pode devolver." para quem não tem `pagamentos.estornar`).
- No cartão do pagamento divergente: selo da situação (`etiqueta-alerta`/`etiqueta-sucesso`), motivo, "Cobrado" e "Recebido" (sempre que houver divergência; o botão usa o recebido), data do pedido de devolução e, em `falhou`, a mensagem do código.
- Botão "Devolver R$ X ao comprador" só com `estornavel && pode('pagamentos.estornar')`; confirmação em dois passos no próprio cartão ("Confirmar devolução" / "Cancelar", com o texto de que devolve o valor recebido inteiro e não se desfaz). Usa `clienteDaLoja(loja.id)` (ação presa à loja, como em integrações).
- Depois do 202: troca o pagamento pelo retornado e consulta o detalhe a cada 3 s, até 60 s, enquanto houver estorno `solicitado` (parar ao desmontar, como `montada` em `integracoes.tsx`); esgotado o prazo, aviso "A devolução foi pedida e está em andamento; atualize a página mais tarde".
- 409: mensagem do conflito e recarrega o detalhe; 403/404: `mensagemDeErro`.
- Trocar `key={indice}` por `key={pagamento.id}`.

## 4. Lista de pedidos — `apps/painel/src/app/(painel)/pedidos/lista-pedidos.tsx`
- Filtro "Só com dinheiro a devolver" (checkbox, `aDevolver=true` na query string; entra em `lerConsulta`, `chave`, `filtrando` e `limpar`).
- Selo "A devolver" (`etiqueta etiqueta-alerta`) ao lado do status no cartão e na coluna Status.
- Faixa no topo: consulta `GET /painel/pedidos?aDevolver=true&porPagina=1` (usa `total`) ao montar a tela; com total > 0 e sem o filtro ligado, `<Aviso tipo="alerta">` "N pedido(s) com dinheiro a devolver ao comprador" com botão/link que liga o filtro. Falha da contagem não quebra a lista (só não mostra a faixa).
- `Aviso` já tem `tipo="alerta"` (`componentes/aviso.tsx`); `etiqueta-alerta`/`etiqueta-sucesso` já existem (usadas em integrações).

## 5. Documentação
- `docs/planos/etapa-5-fatia-5b-estorno-painel.md` (este plano, situação feita) e item no plano geral `etapa-5-pagamentos-frete-fiscal.md`.
- `docs/decisoes/0008-integracoes-pagamentos.md`: seção "Estorno no painel (fatia 5b)"; riscar M1 e B4 nas pendências.

## Ordem de trabalho
1. `docker-subir-etapa` (Postgres via Testcontainers, Redis; MinIO não precisa).
2. Contrato → migração → confirmação/serviço do painel → e2e do estorno.
3. `lib/estornos.ts` + spec → detalhe → lista.
4. Verificação, `seguranca-revisor`, commit "Pagamentos (5, fatia 5b): estorno de divergentes no painel", `docker-parar-tudo`.

## Verificação
- `pnpm --filter @ecommerce/contratos test`, `pnpm --filter @ecommerce/api test` e `test:e2e` só de `test/pagamentos/estorno.e2e.spec.ts` e `test/isolamento/banco.e2e.spec.ts` (com `REDIS_URL`).
- `pnpm --filter @ecommerce/painel test` (specs de `lib/`), e `pnpm turbo run lint typecheck build --filter=...[origin/main]`, `pnpm format:check`.
- No navegador (preview do painel 3001 + API 3000 + worker, `db:migrate` e semente): na Aurora com o provedor falso, criar pedido Pix na loja, deixar expirar (ou cancelar pelo banco local), "Simular pagamento" → divergência `pedido_encerrado`. Conferir: faixa e selo na lista, filtro, aviso e cartão no detalhe, botão só para o dono (entrar como operador: sem botão, com o aviso), devolução indo de "Devolvendo" a "Devolvido" pela consulta periódica. Screenshot de lista e detalhe; celular (375 px) também.
