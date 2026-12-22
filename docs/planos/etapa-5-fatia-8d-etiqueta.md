# Etapa 5, fatia 8d: etiqueta do Melhor Envio (8d-a API, 8d-b painel)

## Contexto
A 8c (commit f83dd3c) liberou a cotação real e a escolha do frete no checkout, e o pedido guarda a foto do frete (`pedidos.frete`: serviço, volumes). Falta o lojista **comprar, gerar, imprimir e cancelar a etiqueta** sem sair da plataforma. Base: `docs/planos/etapa-5-frete-melhor-envio.md` (seção 8d) e a decisão `docs/decisoes/0009-frete.md`.

**Decidido com o usuário em 21/12/2026:**
- Dividir em **8d-a** (contrato, banco, API e worker) e **8d-b** (painel). Um commit cada. Este plano detalha a 8d-a; a 8d-b ganha plano próprio ao começar.
- Permissão nova **`envios.gerir` para dono e gerente** (o operador só vê).
- **Uma etiqueta por volume**: a documentação diz que Correios, J&T e Loggi não aceitam vários volumes num `cart`. Tabela filha `envio_etiquetas`.
- **Documento:** chave da NF-e (44 dígitos, emitida fora da plataforma) ou declaração de conteúdo. O código não decide qual é permitida.

**O que a documentação do Melhor Envio diz (Context7, 21/12/2026):**
- `POST /api/v2/me/cart` (`service`, `from`, `to`, `products`, `volumes`, `options`: `insurance_value`, `invoice.key`, `non_commercial`, `tags`, `platform`) → `{ id }`. Comercial: `invoice.key` e `from.state_register`; declaração: sem `invoice` (ou vazio), `non_commercial: true`, `state_register` vazio ou `ISENTO`. `products` completo é obrigatório (DC-e desde 06/04/2026).
- `POST /api/v2/me/shipment/checkout` `{ orders: [ids] }` gasta o saldo da carteira; `generate` `{ orders }` → `{ [id]: { status, message } }`; `print` `{ orders, mode }` → `{ url }`; `cancel` `{ order: { id, reason_id: "2", description } }` → `{ [id]: { canceled } }`, recusado se já postado (estorno do saldo em 12 h).
- `GET /api/v2/me/orders/{id}` devolve `status`, `paid_at`, `generated_at`, `posted_at`, `canceled_at`, `tracking`, `protocol`: é a consulta do estado real antes de repetir qualquer passo.

## 8d-a: contrato, banco, API e worker

### Contrato (`packages/contratos`)
- `acesso/acesso.ts`: `envios.gerir` em `permissoesLojista`, no dono e no gerente; comentário e `acesso.spec.ts`.
- Novo `envios/envios.ts` (exportado no índice):
  - `documentoEnvioSchema`: união `{ tipo: 'declaracao' }` | `{ tipo: 'nfe', chave }` (44 dígitos, dígito verificador módulo 11 conferido).
  - `compraEnvioEntradaSchema` (strict): `documento` e `servicoId?` (`string 1..64`; obrigatório quando a foto não serve, ver abaixo).
  - `opcoesEnvioRespostaSchema`: opções da cotação nova (reusa `opcaoFreteSchema`).
  - `envioPainelSchema`: `estado`, `servicoId`, `nome`, `transportadora`, `documento` (`tipo` só; a chave não volta inteira: só os 4 últimos), `erroCodigo`, `etiquetas[]` (`volume`, `estado`, `rastreio`, `protocolo`), `solicitadoEm`.
  - `envioConflitoSchema` (`motivo`): `nao_pago`, `pendencia_pagamento` (devolução ou contestação aberta), `envio_existente`, `envio_em_andamento`, `servico_obrigatorio`, `servico_indisponivel`, `frete_indisponivel`, `sem_etiqueta` (provedor sem etiqueta), `nao_cancelavel`.
- `pedidos/painel.ts`: o detalhe ganha `envio: envioPainelSchema.nullable()` e `podeGerirEnvio`.
- Testes em `envios.spec.ts` (chave válida e com dígito errado, união do documento).

### Banco: migração `0027_envios` (skill `nova-tabela-multitenant`)
- `envios`: `id`, `tenant_id`, `pedido_id` (FK composta com a loja), `provedor`, `servico_id`, `nome`, `transportadora`, `volumes` jsonb (`volumeFreteSchema[]`: da foto ou da cotação nova), `documento_tipo` (`nfe`|`declaracao`), `nfe_chave` (null na declaração; CHECK de 44 dígitos e coerência com o tipo), `estado`, `erro_codigo`, `solicitado_em` (marca do pedido, como no estorno), `cancelamento_solicitado_em`, timestamps.
  - Estados (CHECK): `solicitado`, `comprado`, `gerado`, `cancelamento_solicitado`, `cancelado`, `falhou`, e já os da 8e: `postado`, `entregue`, `nao_entregue`.
  - Índice único parcial: **um envio por pedido com `estado <> 'cancelado'`**. Repetir depois de `falhou` reaproveita a mesma linha (marca nova), sem perder etiquetas já pagas.
- `envio_etiquetas`: `id`, `tenant_id`, `envio_id`, `volume` (índice 0..n), `id_externo` (null até o `cart` responder), `estado` (`pendente`, `no_carrinho`, `comprada`, `gerada`, `cancelada`), `protocolo`, `rastreio`, timestamps. Únicos `(tenant_id, envio_id, volume)` e `(tenant_id, id_externo)`.
- RLS forçada nas duas; `app` com SELECT, INSERT e UPDATE por coluna, sem DELETE (como `pagamentos`).
- Função `envios_a_reconsultar(p_limite)` do papel `varredor_pedidos`, no padrão de `estornos_a_reconsultar` (0022): ids e loja dos envios em `solicitado` ou `cancelamento_solicitado` há mais de 15 min.
- Schema Drizzle em `infra/banco/schema/envios.ts`; `db:generate`.

### Provedor (`modules/frete/provedor-frete.ts`)
- `ProvedorFrete` ganha `etiquetas?: OperacoesEtiqueta` (ausente: 409 `sem_etiqueta`):
  - `colocarNoCarrinho(dados) → idExterno`, `consultar(idExterno) → { pago, gerado, cancelado, postado, rastreio, protocolo }`, `comprar(idExterno)`, `gerar(idExterno)`, `urlImpressao(idExterno)`, `cancelar(idExterno)`.
  - Erros como `ErroProvedorFrete`: `saldo_insuficiente`, `cancelamento_recusado`, `credenciais_invalidas`, repetíveis (tempo, 5xx, 429).
- `melhor-envio/provedor-frete-melhor-envio.ts`: implementa com o `ClienteMelhorEnvio` (já tem timeout, teto do corpo, Zod e erros sem `cause`; acrescentar `get`). `to` vem do pedido (nome, CPF, telefone, e-mail, endereço), `from` de `frete_loja` (CPF em `document` ou CNPJ em `company_document`, `state_register` só com NF-e), `products` dos itens do volume (nome da foto do item, quantidade, preço unitário), `insurance_value` = soma do valor declarado do volume, `tags` = `[{ tag: "<loja>:<envio>:<volume>", url: null }]` (para a 8e), `platform` = nome da plataforma. `urlImpressao` confere o host contra o da `MELHOR_ENVIO_URL_*` do ambiente da integração (como `ASAAS_HOSTS_FATURA`).
- `frete-fixo-falso.ts`: etiquetas em memória do processo não servem (réplicas). O falso **não** tem `etiquetas`; a demonstração local da 8d-b usa o servidor falso do Melhor Envio. Registrar.

### Serviço `modules/frete/envios.service.ts` (API) e consumidores (worker)
Espelha `EstornoPagamentoService` (`modules/pagamentos/estorno-pagamento.service.ts`): `solicitar` na API, `processar` no worker, `reconsultar` na varredura, trava por envio no Redis (`chaveRedisDaLoja(tenant, 'envio-trava', id)`, 2 min, soltar por script Lua com o dono).

**Qual serviço e volumes usar:** a foto do pedido serve se `frete.provedor` é o da integração ativa e não é contingência; então `servicoId` é opcional (e, se vier, tem de ser o da foto). Senão (contingência, pedido anterior à 8c, provedor trocado), `servicoId` é obrigatório (409 `servico_obrigatorio`) e a API cota de novo com os itens do pedido (medidas relidas das variações) e pega volumes e nome dessa cotação (409 `servico_indisponivel` se sumiu). O lojista paga o preço da cotação nova; a tela da 8d-b mostra a diferença.

**Rotas** (`pedidos-painel.controller.ts`, `@AcessoLojista('envios.gerir')`):
| Rota | Faz |
|---|---|
| `POST /painel/pedidos/:id/envio/opcoes` | Cotação nova para escolher o serviço. Síncrona, como a do checkout (só leitura no provedor, sem dinheiro). Teto por loja no Redis. |
| `POST /painel/pedidos/:id/envio` (202) | Confere, numa transação com o pedido travado: pedido `pago` (`nao_pago`), sem estorno pedido ou concluído nem contestação aberta (`pendencia_pagamento`), integração com `etiquetas` (`sem_etiqueta` / `frete_indisponivel`). Sem envio: cria o envio e uma etiqueta `pendente` por volume. Com envio `falhou`: volta a `solicitado` com marca nova (documento pode mudar só se nenhuma etiqueta foi paga). Outro estado: `envio_existente` ou `envio_em_andamento`. Grava `envio.solicitado` no outbox (`{ envioId, marca }`, chave com a marca) e auditoria `envio.solicitado`. |
| `POST /painel/pedidos/:id/envio/impressao` | Pede a URL na hora (síncrono, só leitura), só com envio `gerado`; não guarda; teto por loja. |
| `POST /painel/pedidos/:id/envio/cancelar` (202) | Só `comprado` ou `gerado` (senão `nao_cancelavel`). Vira `cancelamento_solicitado`, evento `envio.cancelamento_solicitado`, auditoria. |
| `GET /painel/pedidos/:id` | O detalhe ganha `envio` (todos com `pedidos.ler`) e `podeGerirEnvio`. |

**Compra (`processar`, consumidor `envio.solicitado`, skill `novo-evento-outbox`):** sob a trava e só se o envio ainda está `solicitado` com a mesma marca. Para cada etiqueta, em ordem:
1. Sem `id_externo`: `cart` e **grava o id logo em seguida**, numa transação própria. Resposta perdida aqui deixa no máximo um item não pago no carrinho do lojista (aceito; registrar).
2. `consultar` antes de `comprar`: já pago → pula. **Nunca compra sem consultar**, inclusive na primeira vez depois de gravar o id.
3. `comprar`; `consultar` de novo e grava `comprada`.
4. `gerar` (consultando antes) e grava `gerada` com protocolo e rastreio.
- Todas geradas: envio `gerado`. `saldo_insuficiente` ou recusa definitiva: envio `falhou` com o código (as etiquetas pagas ficam). Erro repetível: a fila repete; a varredura reconsulta depois de 15 min e, sem conclusão, marca `falhou` com `sem_confirmacao`.

**Cancelamento (`envio.cancelamento_solicitado`):** para cada etiqueta `comprada`/`gerada`, `consultar` → já cancelada pula; senão `cancelar` e `consultar`. Todas canceladas: envio `cancelado` (o pedido pode comprar de novo). Recusa (já postada): envio volta ao estado anterior com `erro_codigo = cancelamento_recusado`.

**Varredura:** tarefa no worker no padrão de `tarefas-conciliacao.ts` (cron e lock), usando `envios_a_reconsultar`, ou um passo a mais na varredura da expiração. Escolher o mais simples ao implementar.

**Dados pessoais:** nome, CPF, telefone, e-mail e endereço do comprador e do remetente só vão ao Melhor Envio. Nunca em evento, log, erro ou auditoria (evento leva só `envioId` e `marca`). Conferir o `redact` do logger e acrescentar `nfe_chave`.

### Testes
- `apps/api/test/apoio/melhor-envio-falso.ts`: rotas `cart`, `shipment/checkout`, `generate`, `print`, `cancel`, `orders/:id`, com cenários: resposta perdida depois do `cart` e do `checkout`, saldo insuficiente, cancelamento recusado, tempo esgotado, 429.
- Unitários do provedor (corpo do `cart` para NF-e e declaração, um `cart` por volume, host da impressão, mapa de erros).
- e2e: pedido não pago; dois cliques (um envio só); resposta perdida no `checkout` não compra de novo; evento repetido e fora de ordem (marca antiga); saldo insuficiente e nova tentativa sem recomprar a etiqueta já paga; pedido em contingência exige serviço; cancelar e comprar de novo; cancelamento recusado; operador recebe 403 e gerente consegue; **isolamento entre lojas** (envio e etiquetas de outra loja invisíveis; função de varredura só devolve ids).
- e2e existentes do painel de pedidos que comparam o detalhe: `envio: null`.

### Documentação
`docs/integracoes/melhor-envio.md` (seção Etiqueta e o que conferir no sandbox: código do saldo insuficiente, formato de `tags`, se um volume por `cart` muda o preço nas transportadoras que aceitam vários, aviso do item não pago no carrinho), decisão `0009-frete.md` (tabela da 8d-a), `docs/planos/etapa-5-frete-melhor-envio.md` e o roteiro em `etapa-5-pagamentos-frete-fiscal.md`. Dúvida para o contador em `0009`: quando a declaração de conteúdo é permitida (já listada).

## 8d-b: painel (feita em 21/12/2026; plano [`etapa-5-fatia-8d-b-painel-etiqueta.md`](etapa-5-fatia-8d-b-painel-etiqueta.md))
No detalhe do pedido (`apps/painel/src/app/(painel)/pedidos/detalhe/detalhe-pedido.tsx`): seção "Envio" com estado e rastreio por volume; botão "Comprar etiqueta" (`podeGerirEnvio`) com documento (NF-e ou declaração) e, quando preciso, a escolha do serviço com o preço novo; "Imprimir" (abre a URL nova em outra aba, sem guardar); "Cancelar etiqueta" com confirmação em dois passos; aviso claro de saldo insuficiente ("recarregue a carteira no Melhor Envio"). Navegador a 375 px.

## Verificação (8d-a)
1. Skill `docker-subir-etapa` (Postgres via Testcontainers, Redis).
2. `pnpm --filter @ecommerce/contratos test`, `pnpm --filter @ecommerce/api test` e `test:e2e` dos arquivos de envio, painel de pedidos e checkout.
3. `pnpm turbo run lint typecheck test build --filter=...[origin/main]` e `pnpm format:check`.
4. Agente `seguranca-revisor` → correções → commit "Frete (5, fatia 8d-a): etiqueta na API" → skill `docker-parar-tudo`.

## Como executar (sessão nova, depois do `/clear`)
1. Salvar este plano em `docs/planos/etapa-5-fatia-8d-etiqueta.md` e marcar a 8c como feita / 8d em andamento nos dois planos de roteiro.
2. Implementar **só a 8d-a**.
