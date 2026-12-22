# Etapa 5, frete: Melhor Envio (cotação, etiqueta e rastreio)

## Contexto
O único frete que existe é o falso (`fixo-falso`, valor único), e a produção o recusa. Sem um provedor real, a loja não pode abrir. As fatias 1 a 7 de pagamentos estão feitas; as pendências delas continuam registradas (ver o fim deste plano).

**Decidido com o usuário em 21/12/2026:**
- O lojista conecta a própria conta do Melhor Envio por **OAuth**.
- O comprador **escolhe a transportadora**, com a mais barata já marcada.
- Provedor fora do ar: **valor fixo de contingência** definido pelo lojista. Sem ele, o checkout pede nova tentativa.
- Escopo: cotação, etiqueta e rastreio.

## Divisão: 5 fatias, uma por sessão e um commit cada

| Fatia | Entrega | Depende de |
|---|---|---|
| **8a** | Base na API: categoria `frete`, dados de envio da loja, OAuth e renovação | Aplicativo no sandbox (só para o teste manual) |
| **8b** | Painel: conectar o Melhor Envio e preencher os dados de envio | 8a |
| **8c** | Cotação real na API e escolha no checkout. **Libera a produção** (feita em 21/12/2026; próxima: 8d) | 8a, 8b |
| **8d** | Etiqueta: comprar, gerar, imprimir e cancelar (API e painel). 8d-a (API) e 8d-b (painel) feitas em 21/12/2026 | 8c |
| **8e** | Rastreio: webhook, reconsulta e exibição ao comprador. 8e-a (API) e 8e-b (painel e loja) feitas em 21/12/2026. **Frete concluído no código; falta conferir no sandbox** | 8d |

Cada fatia ganha o detalhamento em `docs/planos/etapa-5-fatia-8x-*.md` ao começar.

## O que a documentação do Melhor Envio diz (21/12/2026)
- Um aplicativo da plataforma, e cada lojista autoriza a própria conta. É o modelo que eles recomendam para multi-loja.
- `access_token` vale 30 dias; `refresh_token`, 45.
- Limite de 250 requisições por minuto por usuário autenticado.
- `User-Agent` com nome da aplicação **e e-mail de contato** é obrigatório: usar um endereço da plataforma, por variável.
- Cotação: `POST /api/v2/me/shipment/calculate`, em cm e kg. Usar `custom_price` e `custom_delivery_time`. Serviço indisponível vem na lista com `error`.
- Etiqueta: `cart` → `shipment/checkout` (gasta o saldo da carteira) → `generate` → `print`.
- Webhook: **um por aplicativo**, não por loja. Assinatura `X-ME-Signature` = HMAC-SHA256 do corpo com o secret do aplicativo. Prazo de resposta de 6 s e 5 tentativas.

## Fatia 8a: base na API

**Contrato** (`packages/contratos/src/integracoes/integracoes.ts`)
- `categoriaIntegracaoSchema` ganha `frete`; novo `provedorFreteSchema` = `falso` | `melhor_envio`.
- `metodos` e `metodosSuportados` só na resposta de pagamento (união por `categoria`). A lista ganha `provedoresFrete`.
- Novo `freteLojaSchema`: remetente (nome, documento, telefone, e-mail, endereço, inscrição estadual opcional) e contingência (valor e prazo, os dois ou nenhum). Reusar `cepSchema`, `telefoneSchema` e `enderecoEntregaSchema`.

**Banco** (migração `0025`, skill `nova-tabela-multitenant`)
- `integracoes_loja`: CHECK do provedor passa a ser por categoria; coluna `credencial_expira_em`.
- Tabela `frete_loja`, uma linha por loja, com RLS forçada.
- Função `integracoes_a_renovar`, no padrão de `lojas_a_conciliar`: devolve só ids, nunca credencial.

**API**
- `IntegracoesService`: hoje a constante `CATEGORIA` fixa `pagamento`; vira parâmetro. Rotas `painel/integracoes/frete/:provedor/...` ao lado das atuais. `TesteConexaoConsumidor` também passa a aceitar `frete`.
- `modules/frete/`: `FabricasFrete` e `ResolvedorProvedorFrete`, espelhando `fabricas-pagamento.ts` e `resolvedor-provedor-pagamento.ts`.
- `ClienteMelhorEnvio` no padrão de `asaas/cliente-asaas.ts`: timeout, `redirect: 'error'`, teto do corpo, Zod, erros normalizados sem `cause`.
- `PROVEDOR_FRETE` sai da configuração. O falso vira uma integração, disponível só onde os falsos valem, e a semente o conecta na Aurora e na Brisa.
- `redact` do logger: tokens, `code` e secret.

**OAuth**
1. `POST .../melhor_envio/autorizar` (só o dono) devolve a URL de autorização. O `state` é aleatório, de uso único, vale 10 min no Redis e fica preso à loja e ao usuário.
2. O retorno cai numa página do **painel**, não da API: o cookie de sessão é `SameSite=Strict` e não viria num redirecionamento de outro site.
3. A página envia `code` e `state` para a API, que confere o `state`, troca o código e guarda os tokens cifrados com `CofreSegredos`. A troca é síncrona: exceção à regra da fila, como no Turnstile, a registrar na decisão.
4. Permissões pedidas: só as de cotação, carrinho, compra, geração, impressão, cancelamento, rastreio e leitura de etiquetas. Pedidas já aqui, para o lojista não ter de autorizar de novo na 8d.

**Renovação:** tarefa diária no worker, no padrão de `tarefas-conciliacao.ts`, para tokens a menos de 10 dias do fim, com trava por loja no Redis. Renovar **não** desativa a integração. Recusa definitiva: `falhou` com `reautorizar`, visível no painel.

**Variáveis:** `MELHOR_ENVIO_URL_*`, `_CLIENT_ID_*` e `_CLIENT_SECRET_*` (sandbox e produção), `_CONTATO`, `_TIMEOUT_MS` (3000) e `PAINEL_URL_PUBLICA`. Só https em produção. Sandbox não vale em produção.

## Fatia 8b: painel
Plano detalhado: [`etapa-5-fatia-8b-painel-frete.md`](etapa-5-fatia-8b-painel-frete.md).

- `integracoes.tsx` ganha a seção Frete, reaproveitando os cartões. "Conectar" leva ao Melhor Envio.
- Página de retorno do OAuth: tira `code` e `state` da URL logo ao abrir (`history.replaceState`).
- Formulário "Dados de envio": remetente e contingência.
- Ativar o Melhor Envio exige teste `ok` **e** remetente preenchido (409 `remetente_incompleto`).

## Fatia 8c: cotação e checkout
Plano detalhado: [`etapa-5-fatia-8c-cotacao-frete.md`](etapa-5-fatia-8c-cotacao-frete.md). Feita em 21/12/2026.

**API**
- `ProvedorFrete.cotar` passa a receber origem, destino e itens com peso, medidas e preço, relidos do banco sob RLS. Conversão: mm → cm para cima, g → kg.
- Cache no Redis por 10 min, com a loja e um resumo do pedido inteiro (integração, origem, CEP, itens e preços). O checkout usa o mesmo cache.

| Situação | Resposta |
|---|---|
| Alguma transportadora atende | Opções ordenadas por preço |
| Nenhuma atende o CEP | Lista vazia: "não entregamos neste CEP". **Não** usa a contingência |
| Timeout, 5xx, 429 ou token recusado, com contingência | Uma opção `contingencia` |
| O mesmo, sem contingência | 503 `frete_indisponivel` |
| Loja sem integração de frete ativa | 409 `frete_indisponivel` |

- Depois de uma falha, 30 s sem chamar o provedor (disjuntor no Redis), para não prender cada checkout por 3 s.
- `checkoutEntradaSchema` ganha `opcaoFreteId`, opcional: sem ele vale a mais barata, e a conferência do total continua. O valor nunca vem do cliente. Opção que sumiu: 409 `frete_alterado`.
- Migração `0026`: o pedido guarda a foto do frete (provedor, serviço, nome, prazo, volumes). A documentação recomenda isso para a etiqueta sair igual à cotação.

**Loja**
- `checkout/page.tsx`: lista de opções num formulário próprio, antes dos dados do comprador, gravando a escolha em cookie como `cep-checkout.ts` já faz. Funciona sem JavaScript, e o total vem sempre do servidor.
- `lib/checkout.ts`: avisos novos. Trocar o CEP apaga a escolha.

**Ordem de publicação:** API antes da loja (o `strictObject` da API antiga recusaria o campo novo).

## Fatia 8d: etiqueta
Plano detalhado: [`etapa-5-fatia-8d-etiqueta.md`](etapa-5-fatia-8d-etiqueta.md). 8d-a (contrato, banco, API e worker) e 8d-b (painel, plano [`etapa-5-fatia-8d-b-painel-etiqueta.md`](etapa-5-fatia-8d-b-painel-etiqueta.md)) feitas em 21/12/2026.
- Migração `0027`: tabela `envios`, com um envio vivo por pedido. Estados: `solicitado`, `no_carrinho`, `comprado`, `gerado`, `postado`, `entregue`, `nao_entregue`, `cancelado` e `falhou`.
- Permissão nova `envios.gerir`, para **dono e gerente** (gasta saldo da carteira; ajuste aqui se quiser só o dono).
- Rota de compra (202) só para pedido `pago`, sem devolução nem contestação aberta. Grava o envio e `envio.solicitado` no outbox (skill `novo-evento-outbox`).
- **Nunca comprar duas vezes.** O id do Melhor Envio é gravado logo depois do `cart` e antes da compra. Só o `checkout` gasta dinheiro; em toda repetição, o consumidor consulta a etiqueta antes de comprar. Um `cart` repetido deixa no máximo um item não pago no carrinho.
- Trava por envio no Redis, como no estorno da 5a.
- Saldo insuficiente: `falhou` com `saldo_insuficiente` e mensagem clara para o lojista recarregar.
- Pedido em contingência: o lojista escolhe o serviço numa cotação nova antes de comprar.
- Documento do envio: o lojista informa a chave da NF-e (44 dígitos) ou escolhe a declaração de conteúdo. O código não decide qual é permitida.
- Impressão: o link é pedido na hora e não é guardado (a etiqueta traz nome e endereço). O host da URL é conferido, como em `ASAAS_HOSTS_FATURA`.
- Cancelamento pelo painel, com confirmação em dois passos.
- Nome, CPF e endereço do comprador vão ao Melhor Envio, mas nunca a evento, log ou erro.

## Fatia 8e: rastreio
Plano detalhado: [`etapa-5-fatia-8e-rastreio.md`](etapa-5-fatia-8e-rastreio.md), que vale onde difere deste resumo. 8e-a (contrato, banco, API e worker) e 8e-b (painel e loja, plano [`etapa-5-fatia-8e-b-telas-rastreio.md`](etapa-5-fatia-8e-b-telas-rastreio.md)) feitas em 21/12/2026. O que falta é conferir no sandbox (lista em `docs/integracoes/melhor-envio.md`).
- `POST /webhooks/frete/melhor_envio`, sem loja no caminho. Assinatura conferida em tempo constante sobre o `rawBody`, com os tetos de `LimitesService` antes.
- A loja vem da `tag` que a 8d grava na etiqueta. Ela só escolhe o contexto: o envio precisa existir nessa loja, sob RLS, com o mesmo id externo.
- Dedupe em `webhooks_recebidos`. O evento não traz id próprio: usar etiqueta + evento + status.
- O consumidor consulta o estado real no provedor antes de gravar. O estado nunca volta atrás.
- Reconsulta diária dos envios em trânsito: o webhook desiste depois de 5 tentativas.
- Painel: situação e código no detalhe do pedido, filtro "a enviar". Loja: situação e link de rastreio em `/pedido/[id]`, sem endereço nem nome (regra da 0006).
- E-mail ao comprador fica para a etapa de e-mail transacional.

## Verificação (em toda fatia)
1. Skill `docker-subir-etapa` no início.
2. Servidor falso em `apps/api/test/apoio/melhor-envio-falso.ts`, no padrão de `asaas-falso.ts`: timeout, 429, 5xx, saldo insuficiente, token vencido e resposta perdida depois da compra.
3. Testes essenciais:
   - **8a:** `state` de outra loja, repetido ou vencido; renovação em 2 réplicas; isolamento.
   - **8c:** todas as linhas da tabela de situações; opção adulterada; cache não vaza entre lojas.
   - **8d:** resposta perdida na compra não compra de novo; dois cliques; pedido não pago.
   - **8e:** assinatura errada, evento repetido, evento fora de ordem e `tag` apontando para outra loja.
4. e2e existentes que esperam o frete fixo (checkout, cobrança, expiração, estorno, painel): conectar o falso no apoio dos testes.
5. `pnpm turbo run lint typecheck test build` filtrado, `pnpm format:check`, e2e do que mudou e navegador a 375 px (8b, 8c, 8d e 8e).
6. Agente `seguranca-revisor` → correções → commit → skill `docker-parar-tudo`.

**Documentação:** `docs/integracoes/melhor-envio.md`, decisão `0009-frete.md`, plano geral da etapa 5 e CLAUDE.md da loja.

## Depende de você
- Criar conta e aplicativo no **sandbox** do Melhor Envio e cadastrar a URL de retorno. Os testes automáticos não precisam disso.
- Aplicativo de produção antes de abrir a loja.
- Definir o e-mail de contato da plataforma para o `User-Agent`.

## A conferir no sandbox
- Se o `refresh_token` muda a cada renovação e se o antigo deixa de valer na hora.
- Formato de `custom_price` (texto ou número) e dos volumes na resposta.
- Código do erro de saldo insuficiente.
- Se a `tag` volta em todos os eventos e o formato exato da assinatura (hex ou base64).

## Dúvidas para o contador e o jurídico (registrar em `docs/`)
- Quando o lojista pode usar declaração de conteúdo em vez de NF-e.
- Envio dos dados do comprador ao Melhor Envio no aviso de privacidade.

## Fora do escopo
Frete grátis e cupons, SuperFrete e Frenet, logística reversa, várias origens, cotação na página do produto e emissão de NF-e.

## Como executar (sessão nova, depois do `/clear`)
O usuário revisou o plano em 21/12/2026 e pediu para salvá-lo e implementar depois do `/clear`.
1. Salvar este plano em `docs/planos/etapa-5-frete-melhor-envio.md` e atualizar o roteiro em `docs/planos/etapa-5-pagamentos-frete-fiscal.md` (ainda não foi feito: a sessão de planejamento só podia escrever este arquivo).
2. Detalhar a fatia 8a em `docs/planos/etapa-5-fatia-8a-base-frete.md`.
3. Implementar **só a 8a**. As demais ficam para sessões próprias.

## Pendências de pagamento que continuam abertas
- **Conferir no sandbox do Asaas** se o webhook é criado sem e-mail. Se for recusado, nenhum lojista ativa o Asaas em produção.
- Widget real do Turnstile.
- Cobrança duplicada paga, que hoje só aparece no log, e cobrança estornada ou contestada com o webhook perdido.
- Cancelar pedido pago.
- PR para a `main`: 43 commits à frente, 2 sem push, e o CI só roda em PR ou na `main`.
