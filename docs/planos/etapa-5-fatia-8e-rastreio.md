# Etapa 5, fatia 8e: rastreio do Melhor Envio (8e-a API, 8e-b telas)

## Contexto
A 8d (commits 21d9d08, 8f56f9f e 2f283e3) compra, gera, imprime e cancela a etiqueta. Depois disso o envio para em `gerado`: ninguém sabe se o pacote foi postado ou entregue, e o comprador não tem o código de rastreio. A 8e fecha o frete: recebe o webhook do Melhor Envio, reconsulta os envios em trânsito e mostra a situação no painel e na loja. Base: `docs/planos/etapa-5-frete-melhor-envio.md` (seção 8e) e decisão `0009-frete.md`.

**Decidido com o usuário em 21/12/2026:**
- Dividir em **8e-a** (contrato, banco, API e worker) e **8e-b** (painel e loja), um commit e uma sessão cada.
- O filtro "A enviar" entra agora. Pedidos enviados sem etiqueta da plataforma continuam nele; "Marcar como enviado" à mão fica para uma fatia própria.

**O que a documentação diz (Context7 e página de webhooks, 21/12/2026):**
- Um webhook por aplicativo, cadastrado à mão na Área Dev. Só avisa de etiquetas geradas pelo mesmo aplicativo.
- `X-ME-Signature`: HMAC-SHA256 do corpo com o secret do aplicativo. O exemplo tem 44 caracteres e termina em `=`, ou seja, **base64** (a página não diz).
- Corpo: `{ event, data: { id, protocol, status, tracking, self_tracking, tags: [{ tag, url }], posted_at, delivered_at, ..., tracking_url } }`. Sem id próprio do evento.
- Eventos: `order.created`, `pending`, `released`, `generated`, `received`, `posted`, `delivered`, `cancelled`, `undelivered`, `paused`, `suspended`.
- Resposta em até 6 s; 5 tentativas, uma a cada 15 min; depois o aviso é descartado.
- `tracking` pode chegar até 1 dia útil depois da postagem.
- Relato no fórum (`E-WBH-0002`): o cadastro da URL faz uma requisição de teste e recusa resposta de erro. O corpo desse teste não está documentado.

---

## 8e-a: contrato, banco, API e worker

### Contrato (`packages/contratos`)
- `envios/envios.ts`:
  - `estadoEtiquetaSchema` ganha `postada`, `entregue` e `nao_entregue`.
  - `codigoRastreioSchema` (`^[A-Za-z0-9-]{1,64}$`) e `urlRastreio(codigo)` → `https://www.melhorrastreio.com.br/rastreio/<codigo>`. O link é montado por nós; o `tracking_url` do webhook nunca é usado.
  - `etiquetaPainelSchema` ganha `urlRastreio` (nullable).
  - `envioCompradorSchema`: `situacao` (`postado` | `entregue` | `nao_entregue`), `transportadora`, `rastreios: [{ codigo, url }]`. Sem nome, endereço, protocolo ou id.
- `pedidos/pedidos.ts`: `pedidoRespostaSchema` ganha `envio: envioCompradorSchema.nullable()` (null até a postagem).
- `pedidos/painel.ts`: consulta ganha `aEnviar`, e o resumo ganha `envioEstado: estadoEnvioSchema.nullable()`.
- Os `Record<EstadoEtiqueta, ...>` do painel param de compilar: acrescentar só os rótulos na 8e-a.

### Banco: migração `0028_rastreio` (skill `nova-tabela-multitenant`)
- `envio_etiquetas`: CHECK do estado com os três valores novos.
- `envios.rastreado_em` (nullable): última consulta de rastreio. GRANT de UPDATE dessa coluna para `app`.
- Função `envios_a_rastrear(p_limite)`, no padrão de `envios_a_reconsultar` (0027): dona `varredor_pedidos`, `SECURITY DEFINER`, rodízio entre lojas, devolve só loja e id. Traz envios em `comprado`, `gerado`, `postado` ou `nao_entregue`, pedidos há menos de 60 dias e com `coalesce(rastreado_em, solicitado_em)` há mais de 24 h.
- Policy `envios_varredor` e GRANT de colunas do varredor ampliados; índice parcial para a varredura.
- `webhooks_recebidos` não muda (`provedor = 'melhor_envio'`).

### Situação e estados
- `SituacaoEtiqueta` (`provedor-frete.ts`) ganha `entregue` e `naoEntregue`. `EtiquetasMelhorEnvio.consultar` os lê de `delivered_at` e do `status`; `rastreio` = `tracking` ou, sem ele, `self_tracking`.
- `estadoPelaSituacao` sai de `envios.service.ts` para `envios.ts`, com testes, e **só avança**: `gerada` → `postada` → `nao_entregue` → `entregue`. Etiqueta já postada ignora `cancelado`.
- `estadoPelasEtiquetas`, sobre as não canceladas: todas entregues → `entregue`; alguma não entregue → `nao_entregue`; alguma postada ou entregue → `postado`; o resto como hoje.
- **Cuidado com o que a 8d já faz** (`PAGAS` e `COMPROMETIDAS` passam a incluir os estados novos):
  - `comprarTravado` só pula `gerada`: tem de pular também as postadas em diante. Senão, tentar de novo um envio parcial regride a etiqueta.
  - `concluirCompra` grava `gerado` fixo: passa a usar `estadoPelasEtiquetas`.
  - `reconsultarTravado` exige todas `gerada`: aceitar "gerada ou além".
  - `cancelarTravado`, ao ver `postado`, grava a etiqueta `postada` antes de voltar. Assim um aviso de postagem que chegou durante o cancelamento não se perde.

### Rastreio: `modules/frete/rastreio-envios.service.ts` (worker)
`rastrear(envioId)`, usado pelo consumidor do webhook e pela varredura:
1. Lê o envio e as etiquetas sob RLS. Só age em `comprado`, `gerado`, `postado`, `nao_entregue` e `falhou`; em compra ou cancelamento, ignora (outro processo cuida).
2. Consulta cada etiqueta com `id_externo` ainda não final, fora de transação. O adaptador vem do **provedor do envio, ativo ou não**: novo `ResolvedorProvedorFrete.doProvedor`, sobre `IntegracoesLeitura.doProvedor`. Desativar o frete não pode parar o rastreio.
3. Numa transação, com o envio travado (`for update`) e relido, aplica a regra "só avança", grava rastreio e protocolo (nunca apaga um código já gravado), recalcula o envio e atualiza `rastreado_em`. Dispensa a trava do Redis: nada é comprado aqui.
4. Mudança de estado gera auditoria: `envio.postado`, `envio.entregue`, `envio.nao_entregue`, `envio.cancelado`.

| Caso | Resultado |
|---|---|
| Envio `falhou` com um volume já postado | Atualiza só a etiqueta; o envio continua `falhou` |
| Todas canceladas fora da plataforma | Envio `cancelado`; o pedido pode comprar de novo |
| Parte cancelada, nenhuma postada | `falhou` com `etiqueta_cancelada` |
| `paused`, `suspended` ou status desconhecido | Nada muda |
| Integração desconectada, 404 ou credencial recusada | Marca `rastreado_em`, registra o código no log e não repete na hora |
| Tempo, 5xx ou 429 | Erro repetível: a fila tenta de novo |

### Webhook: `POST /webhooks/frete/melhor_envio`
Controller e serviço em `modules/frete/`, registrados no `FreteApiModule`, com `@Publica()` e `@Webhook()` como em `webhooks-pagamento.controller.ts`.
1. **Assinatura primeiro:** HMAC do `rawBody` com o secret de cada ambiente permitido (`FabricaFreteMelhorEnvio.assinaturaValida`), decodificado de base64 e comparado com `timingSafeEqual`. Não toca no banco nem no Redis.
2. **Inválida ou ausente:** conta por IP (`LimitesService.contarPorIp`, IP pela `redeDoIp`) e responde 401, ou 429 acima de 30 em 15 min. O teto vale **só para falhas**. Difere do plano geral, que punha os tetos antes: todos os avisos vêm dos mesmos IPs, sem lista publicada, e uma rajada legítima seria barrada.
3. **Válida, mas sem utilidade:** 200 sem gravar. Vale para corpo desconhecido (inclusive o teste do cadastro), evento fora de `posted`, `delivered`, `undelivered` e `cancelled`, e `tag` ausente ou malformada.
4. **Loja pela `tag`** (`<loja>:<envio>:<volume>`): ela só escolhe o contexto. Sob RLS, a etiqueta precisa existir nessa loja com o mesmo envio, volume e `id_externo`. Senão, 200 com aviso no log, sem ids do corpo.
5. **Grava** em `webhooks_recebidos` (`evento_externo_id` = `<etiqueta>:<evento>`, corpo só com o normalizado) e `envio.rastreio_notificado` no outbox, na mesma transação (skill `novo-evento-outbox`). Repetido responde 200.

O consumidor `envio-rastreio.consumidor.ts` entra no `worker.module.ts` e chama `rastrear`. O estado do webhook nunca é gravado: vale o que a consulta responde.

### Reconsulta
Em `tarefas-renovacao.ts`, mesma fila `renovacao-frete`: scheduler `varrer-rastreio` a cada 30 min e job `rastrear-envio` por envio, com o dia no id. Cada envio é consultado no máximo uma vez por dia pela varredura, e quem recebeu webhook há pouco não entra. Cobre aviso perdido e código de rastreio que chega depois da postagem.

### Respostas da API
- `EnviosService.doPedido`: `urlRastreio` por etiqueta.
- `PedidosService.resposta`: `envio` do comprador, lido do envio vigente e só a partir de `postado`. O acesso continua o mesmo (cookie do carrinho que criou o pedido).
- `PedidosPainelService.listar`: `envioEstado` e filtro `aEnviar` = pedido pago, sem pagamento estornado nem contestação aberta (mesmo critério de `pendenciaPagamento`) e sem envio vigente em `postado`, `entregue` ou `nao_entregue`.

### Testes
- `melhor-envio-falso.ts`: status `delivered` e `undelivered`, e `webhook(id, evento)`, que devolve corpo e assinatura.
- Unitários: assinatura (certa, errada, hex, vazia, tamanho diferente), as duas funções de estado, `urlRastreio`, leitura do status.
- e2e, novo `test/frete/rastreio.e2e.spec.ts`:
  - assinatura errada não grava nada; as falhas chegam ao 429 e uma assinatura válida do mesmo IP continua passando;
  - postado → entregue; evento repetido grava uma vez; evento fora de ordem não regride;
  - webhook dizendo "entregue" com o provedor dizendo "postado" grava `postado`;
  - `tag` de outra loja, etiqueta inexistente e corpo de teste respondem 200 sem gravar;
  - dois volumes, um postado; cancelamento por fora (total e parcial); nova tentativa com um volume já postado não o recompra nem regride;
  - integração desativada continua rastreando;
  - varredura: janela de 24 h, limite de 60 dias, segunda rodada não repete;
  - resposta ao comprador sem dado pessoal e null antes da postagem; filtro `aEnviar`.
- `banco.e2e.spec.ts` (isolamento): função nova na lista, coluna nova na matriz, varredor sem acesso a documento ou volumes.

---

## 8e-b: painel e loja (sessão própria)
Plano detalhado: [`etapa-5-fatia-8e-b-telas-rastreio.md`](etapa-5-fatia-8e-b-telas-rastreio.md), que vale onde difere deste resumo. Feita em 21/12/2026.

**Painel**
- `lib/envios.ts` e `detalhe/envio.tsx`: código de rastreio como link (nova aba, `noopener noreferrer`) e situação por volume.
- Corrigir uma lacuna da 8d-b: a API aceita cancelar um envio `falhou` com etiquetas no provedor, mas `acoesEnvio` não mostra o botão. Com o cancelamento por fora, o caso fica mais comum. Ajustar também o texto de `etiqueta_cancelada` ("cancele o envio e compre de novo").
- `lista-pedidos.tsx`: caixa "A enviar" na query string, como `aDevolver`, e selo da situação do envio.

**Loja** (`(checkout)/pedido/[id]/page.tsx`, regra pura em `lib/pedido.ts`)
- Bloco "Entrega" a partir da postagem: "Postado", "Entregue" ou "Não entregue: fale com a loja", transportadora e links de rastreio. Sem endereço nem nome, sem JavaScript e sem atualização automática.

**Ordem de publicação:** API antes da loja e do painel (eles passam a exigir os campos novos).

**Demonstração:** `demo:melhor-envio` ganha os comandos `postar`, `entregar` e `nao-entregar`, que enviam o webhook assinado à API local.

---

## Verificação (nas duas)
1. Skill `docker-subir-etapa`: Postgres e Redis.
2. `pnpm --filter @ecommerce/contratos test`, `pnpm --filter @ecommerce/api test` e `test:e2e` de `test/frete`, `test/isolamento`, `test/pedidos` e painel de pedidos.
3. `pnpm turbo run lint typecheck test build --filter=...[origin/main]` e `pnpm format:check`.
4. 8e-b: no navegador, também a 375 px, comprar a etiqueta na Aurora → `postar` → conferir painel e loja → `entregar` → conferir de novo e o filtro "A enviar".
5. Agente `seguranca-revisor` → correções → commit "Frete (5, fatia 8e-a): rastreio na API" (ou 8e-b) → skill `docker-parar-tudo`.

**Documentação:** `docs/integracoes/melhor-envio.md` (seção Rastreio e cadastro do webhook), `docs/decisoes/0009-frete.md`, `etapa-5-frete-melhor-envio.md` e o roteiro `etapa-5-pagamentos-frete-fiscal.md`.

## Depende de você
- Cadastrar o webhook na Área Dev do Melhor Envio, em cada aplicativo: `<API_URL_PUBLICA>/webhooks/frete/melhor_envio`. No sandbox local exige um túnel. Os testes automáticos não precisam disso.

## A conferir no sandbox
- Se o teste do cadastro vem assinado. Se não vier, a URL será recusada (respondemos 401) e será preciso tratar esse caso.
- Se a `tag` volta no webhook. Sem ela, só a reconsulta diária atualiza.
- Assinatura em base64, `delivered_at` e `self_tracking` em `GET /orders/{id}`, e o link do Melhor Rastreio com o nosso código.
- O que acontece com etiqueta vencida (`expired_at`): por ora nada muda sozinho, e o lojista cancela pelo painel.

## Fora do escopo
E-mail ao comprador (etapa de e-mail transacional), "Marcar como enviado" à mão, aviso de entrega pausada, histórico de movimentações (a API não oferece) e logística reversa.

## Como executar (sessão nova, depois do `/clear`)
1. Salvar este plano em `docs/planos/etapa-5-fatia-8e-rastreio.md` e apontar para ele nos dois planos de roteiro.
2. Implementar **só a 8e-a**. A 8e-b fica para outra sessão.
