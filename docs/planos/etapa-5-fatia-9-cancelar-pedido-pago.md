# Próximas etapas até os pilotos e plano do cancelamento de pedido pago

## Context
O e-mail transacional terminou na fatia 4c. Pelo roteiro (`docs/planos/etapa-5-pagamentos-frete-fiscal.md`), o próximo item é **cancelar pedido pago**. Hoje um pedido pago é final: o lojista não consegue desistir da venda pelo painel. Se devolver o dinheiro direto no Asaas, o pedido continua `pago` e o estoque não volta.

**Decidido com o usuário em 22/12/2026:**
- A próxima etapa é cancelar pedido pago.
- O estoque volta sempre, inteiro.
- Com etiqueta comprada, é preciso cancelar a etiqueta antes.
- Dono e gerente podem cancelar.

## Roteiro até os pilotos

| Ordem | Etapa | Depende de você |
|---|---|---|
| 1 | **Cancelar pedido pago** (9a e 9b, abaixo) | Nada |
| 2 | **Fiscal: NF-e** | Escolher a API fiscal; o contador valida as regras |
| 3 | **Painel Master**: lojas, convite, suspensão, acesso assistido, problemas do outbox | Nada |
| 4 | **Pixel e GA4 com consentimento; observabilidade; infraestrutura dos pilotos** | AWS ou GCP; textos jurídicos (LGPD) |
| Depois | Mercado Pago (segundo gateway do MVP), assinaturas, site comercial | Preços, planos e período de teste |

Se a API fiscal não estiver escolhida ao fim da 9b, fazer o Master antes. Cada etapa ganha plano próprio.

**Em paralelo:**
- Pedir já as propostas de API fiscal e falar com o contador.
- `gleidson` está 63 commits à frente da `main` e tem 13 sem push. O CI só roda em PR ou push na `main`: abrir um PR antes da 9a.
- Conferir no sandbox o Asaas e o Melhor Envio; criar a conta no Resend com o domínio de envio.

---

# Cancelar pedido pago

## Decisões de desenho

| Tema | Escolha | Por quê |
|---|---|---|
| Devolução | Novo motivo de divergência `pedido_cancelado`, gravado já com o estorno `solicitado` | Reaproveita consumidor, reconsulta, webhook, aviso de falha, filtro "a devolver" e nova tentativa |
| Evento | Não grava `pagamento.divergente`; só `pedido.cancelado` (já sai de `transicionar`) e `pagamento.estorno_solicitado` | O lojista não precisa de aviso do que ele mesmo fez |
| Atomicidade | Pedido, estoque, estorno, eventos e auditoria na mesma transação. O pedido fica `cancelado` na hora; o dinheiro volta pelo worker | Não há estado intermediário |
| Falha na devolução | O pedido continua cancelado; **só o dono** tenta de novo, pela rota atual | A permissão `pagamentos.estornar` não muda |
| Estoque | Reserva `baixada` vira `liberada`; o disponível sobe; movimentação `entrada`, origem `pedido` | Sem tipo novo no banco. O `reservado` não muda, porque já saiu na baixa |
| Data do pagamento | `pago_em` fica no pedido cancelado | Hoje `transicionar` a apagaria, e o CHECK obriga |
| Dinheiro que já voltou | Pagamento já `estornado` (no provedor ou contestação perdida): cancela e devolve o estoque, sem novo estorno | Fecha o caso de hoje, em que o pedido fica preso em `pago` |

**Quando recusa (409, com motivo):**

| Motivo | Caso |
|---|---|
| `nao_pago` | Pedido em outro status, inclusive já cancelado |
| `etiqueta_ativa` | Envio em andamento, comprado ou gerado, ou `falhou` com etiqueta no provedor |
| `ja_enviado` | Envio `postado`, `entregue` ou `nao_entregue` |
| `contestacao_aberta` | Chargeback em disputa |
| `pagamento_indisponivel` | Provedor do pagamento desconectado, ou nenhum pagamento aprovado ou estornado |

## Fatia 9a: contrato, banco e API

0. Copiar este plano para `docs/planos/etapa-5-fatia-9-cancelar-pedido-pago.md`. Skills `docker-subir-etapa` (Postgres e Redis) e `novo-campo-ponta-a-ponta`.
1. **Contrato** (`packages/contratos/src`):
   - `acesso/acesso.ts`: permissão `pedidos.cancelar` (dono e gerente).
   - `pedidos/pedidos.ts`: `pedido_cancelado` em `MOTIVOS_DIVERGENCIA`. O rótulo em `apps/painel/src/lib/estornos.ts` e o texto em `emails/modelos/avisos-lojista.ts` entram já aqui, se o TypeScript exigir.
   - `pedidos/painel.ts`: `cancelamentoConflitoSchema` e, no detalhe, `cancelamento: { permitido, motivo }`, com `default` para o painel novo aceitar a API antiga.
2. **Banco** (migração `0038`): CHECK `pagamentos_divergencia_valida` com o motivo novo; `pedidos_datas_coerentes` passa a exigir `pago_em` em `pago` e a aceitá-lo em `cancelado`. Sem tabela, coluna ou permissão nova.
3. **Pedidos e estoque:**
   - `pedidos/transicoes-pedido.ts`: `pago → cancelado`, com o efeito novo `devolver`.
   - `PedidosService.transicionar`: aplica o efeito só às reservas `baixada` (o pagamento tardio deixa também uma `liberada`). Se não cobrirem todos os itens, `ReservasInconsistentesError`. Preserva `pago_em`.
   - `EstoqueService.devolver(tx, reservaId)`: guardado pelo status, ao lado de `baixar`.
4. **Estorno:** extrair de `EstornoPagamentoService.solicitar` a gravação do pedido de estorno (UPDATE, evento com a marca, auditoria) para uma função em `estorno-pagamento.ts`, usada pelos dois caminhos.
5. **Envio:** `EnviosService` ganha `conferirParaCancelarPedido(tx, …)`, sobre `vigente` com trava. Envio `falhou` sem etiqueta no provedor passa a `cancelado`.
6. **Serviço e rota:** `CancelamentoPedidoService` em `modules/pedidos-painel`, e `POST /painel/pedidos/:id/cancelar`, corpo vazio, que responde 202 com o detalhe.
   - Confere o provedor antes da transação.
   - Trava nesta ordem: pagamento, pedido, envio, estoque por variação. A confirmação de pagamento já usa pagamento → pedido, e a compra de etiqueta, pedido → envio.
   - Grava `divergencia`, `divergente_em`, `valor_recebido_centavos` e o estorno.
   - Auditoria `pedido.cancelado`, com quem cancelou.

Commit: "Pedidos (5, fatia 9a): cancelar pedido pago na API"

## Fatia 9b: painel, loja e e-mail

1. **Painel** (`pedidos/detalhe/detalhe-pedido.tsx` e `lib/cancelamento.ts`, novo):
   - Botão "Cancelar pedido" para quem tem a permissão, com confirmação no molde do estorno.
   - A confirmação mostra o valor a devolver, diz que os itens voltam ao estoque e que não dá para desfazer. Avisa também: "Se você já enviou por fora da plataforma, não cancele".
   - Não permitido: explicar o motivo. Em `etiqueta_ativa`, apontar para o cancelamento da etiqueta.
   - O acompanhamento da devolução (`estornoTerminou`) já existe.
2. **Loja** (`lib/pedido.ts` e `pedido/[id]/page.tsx`): em pedido cancelado, "Devolução em andamento" com o pagamento `aprovado` e "Valor devolvido" com `estornado`.
3. **E-mail ao comprador** `pedido_cancelado`:
   - Migração `0039` (CHECK de `emails_pedido`), tipo em `filas.ts`, linha em `email-pedido.consumidor.ts`, modelo novo e `montarCancelado` em `emails-pedido.service.ts`.
   - Só sai com o pedido cancelado, `pago_em` preenchido e até 12 h depois de `encerrado_em`.
   - Diz que a devolução foi pedida, sem prometer data; no cartão, que pode levar até 10 dias úteis para aparecer na fatura.
4. **Docs:** decisões 0006, 0007, 0008, 0009 e 0010, `asaas.md` e o roteiro.

Commit: "Pedidos (5, fatia 9b): cancelar pedido pago no painel, na loja e por e-mail"

## Testes
- **Unidade:** transições e efeitos, permissão por papel, contrato, textos do painel e da loja, snapshot do e-mail.
- **e2e, `pedidos/cancelamento` (novo):**
  - Pix e cartão: pedido cancelado, saldo de volta, uma movimentação por item e `pago_em` mantido; o worker conclui o estorno.
  - Dois cancelamentos ao mesmo tempo: um só estorno e uma só volta de estoque.
  - Cancelar e comprar etiqueta ao mesmo tempo: só um vence.
  - Cada motivo de recusa, sem nada gravado.
  - Dinheiro já devolvido: cancela sem novo estorno. Pedido pago com atraso: devolve só a reserva baixada.
  - Estorno recusado: pedido segue cancelado, aviso sai e o dono tenta de novo; o gerente recebe 403 nessa rota.
  - Operador e somente leitura: 403. Pedido de outra loja: 404.
- **e2e de e-mail (9b):** um por pedido; nenhum para pedido cancelado sem pagamento.

## Verificação (em cada fatia)
1. `pnpm turbo run lint typecheck test build --filter=...[origin/main]` e `pnpm format:check`.
2. `pnpm --filter @ecommerce/api test:e2e` com `pedidos`, `pagamentos`, `frete` e `isolamento`; na 9b, também `emails`.
3. Na 9b, com API, worker, loja e painel no ar: pagar um pedido da Aurora com o provedor falso, cancelar, conferir saldo, devolução, página do comprador e e-mail (`demo:resend`). Repetir com etiqueta comprada. Conferir em 375 px e por teclado.
4. Agente `seguranca-revisor` antes do commit; depois dele, skill `docker-parar-tudo`.

## Limites a registrar
- Pacote que voltou (`nao_entregue`) não é cancelável aqui: fica para trocas e devoluções.
- Cancelamento parcial e estorno parcial ficam de fora.
- Envio feito fora da plataforma não é detectado; só há o aviso na confirmação.
- **Jurídico:** direito de arrependimento (7 dias) e quem paga o frete na devolução. O código devolve sempre o total.
- **Fiscal:** quando houver NF-e, cancelar o pedido terá de tratar a nota já emitida.
- **Deploy:** migração, depois todos os workers, depois API, painel e loja. A 9a precisa estar em todas as réplicas da API antes da 9b, que traz o botão: a API e o painel antigos não abrem o detalhe de um pedido com o motivo `pedido_cancelado`.
- **Estorno parcial feito na conta do Asaas (revisão da 9a, médio M1):** se o lojista já devolveu parte do valor por lá, o adaptador entende que há estorno em andamento. O pedido é cancelado, mas a devolução fica em `solicitado`: não chega ao Asaas, não gera aviso e o dono não consegue repetir. A regra vem da 5a. Conferir no sandbox como o Asaas mostra o estorno parcial (e se `DONE` aparece antes de `REFUNDED` no total) e então marcar `falhou` com um código próprio. Resolver antes dos pilotos.
- **Variação excluída (revisão da 9a, baixo B3):** a variação única vendida até zerar pode ter sido excluída ao gerar a matriz de tamanhos. Os itens do pedido cancelado voltam ao saldo dela, que não aparece no painel.
