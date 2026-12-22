# Melhor Envio (frete)

Adaptador de `ProvedorFrete` para o Melhor Envio (`apps/api/src/modules/frete/melhor-envio/`). A etapa 5, fatia 8a, entregou a conexão da conta do lojista (OAuth), o teste de conexão e a renovação dos tokens; a 8b, as telas no painel e a ação de desconectar; a 8c, a cotação real com cache, disjuntor e contingência, e a escolha do frete no checkout. A 8d trouxe a etiqueta e a 8e, o rastreio: 8e-a na API e 8e-b nas telas do painel e da loja. Decisões em `docs/decisoes/0009-frete.md`. Documentação oficial: docs.melhorenvio.com.br, lida em 21/12/2026.

**Nada aqui foi conferido contra o Melhor Envio real.** Os testes usam um servidor falso (`apps/api/test/apoio/melhor-envio-falso.ts`). As dúvidas estão em "A conferir no sandbox".

## Como funciona
1. O dono pede a autorização (`POST /painel/integracoes/frete/melhor_envio/autorizar`, com o ambiente). A API devolve a página do Melhor Envio.
2. Ele entra na própria conta e autoriza o aplicativo da plataforma.
3. O Melhor Envio volta para `${PAINEL_URL}/integracoes/melhor-envio/retorno` com `code` e `state` (ou `error`, se o lojista recusar). A página tira os valores da URL antes de carregar a sessão e não manda referrer.
4. O painel manda os dois para `POST .../melhor_envio/concluir`. A API confere o `state`, troca o código pelos tokens e os guarda cifrados. A integração fica `nao_testada` e inativa.
5. O dono testa a conexão. O teste é uma cotação com o pacote de exemplo da documentação, sem dado pessoal.
6. Ativar exige o teste `ok` e os dados de envio (409 `remetente_incompleto`). Com os dois, ativa (desde a 8c).
7. Desconectar (`POST .../melhor_envio/desconectar`) apaga os tokens e o vencimento guardados aqui e desativa. **Não revoga a autorização na conta do lojista no Melhor Envio.**

| O que a API usa | Rota do Melhor Envio |
|---|---|
| Página de autorização | `GET /oauth/authorize` |
| Trocar o código e renovar os tokens | `POST /oauth/token` |
| Teste de conexão e cotação | `POST /api/v2/me/shipment/calculate` |

Permissões pedidas: `shipping-calculate`, `cart-read`, `cart-write`, `shipping-checkout`, `shipping-generate`, `shipping-print`, `shipping-cancel`, `shipping-tracking` e `orders-read`. São as de todas as fatias, para o lojista não ter de autorizar de novo na 8d.

## Tokens
- O `access_token` vale 30 dias e o `refresh_token`, 45.
- O worker renova todo dia, às 3 h, os que vencem em menos de 10 dias. Renovar não desativa a integração nem apaga o resultado do teste.
- Se o Melhor Envio recusa o `refresh_token`, a integração fica `falhou` com `reautorizar`, e o lojista precisa conectar de novo. O mesmo vale para token vencido há mais de 15 dias. Nesse estado, testar responde 409 `reautorizar`.

### Respostas de erro do `/oauth/token`
A documentação só mostra o 401 `invalid_client`. O resto segue o padrão do OAuth 2.0 (RFC 6749). Na dúvida, o erro é tratado como da plataforma: marcar uma loja à toa obrigaria o lojista a conectar de novo sem necessidade.

| Resposta | Tratamento |
|---|---|
| `invalid_grant`, ou 401 `invalid_request` | `reautorizar`: só o lojista resolve |
| Qualquer outro 4xx (`invalid_client`, 400 `invalid_request`, sem código) | `aplicativo_recusado`: aviso no log, a fila repete, nenhuma loja é marcada |
| 429 | `limite_provedor`: a fila repete |
| 5xx, rede ou tempo esgotado | `provedor_indisponivel`: a fila repete |

Muitos `aplicativo_recusado` no log significam id, segredo ou URL de retorno errados no ambiente. Se a causa for um código de recusa que não conhecemos, ajuste a tabela e o cliente.

## Configuração
O id, o segredo e o contato vão juntos, com `PAINEL_URL`. Com só uma parte, a API e o worker não sobem. Sem nada, o Melhor Envio não aparece no painel.

| Variável | Padrão | Uso |
|---|---|---|
| `MELHOR_ENVIO_CLIENT_ID_SANDBOX` / `_PRODUCAO` | — | Id do aplicativo (número). Sem ele, o ambiente fica indisponível. |
| `MELHOR_ENVIO_CLIENT_SECRET_SANDBOX` / `_PRODUCAO` | — | Segredo: cofre do ambiente, nunca no repositório. |
| `MELHOR_ENVIO_CONTATO` | — | E-mail da plataforma. Vai no `User-Agent`, exigência deles. |
| `MELHOR_ENVIO_URL_SANDBOX` / `_PRODUCAO` | `https://sandbox.melhorenvio.com.br` / `https://melhorenvio.com.br` | Em produção, só https. |
| `MELHOR_ENVIO_TIMEOUT_MS` | `3000` | Até 4000: a loja espera a API por 5 s. A renovação, no worker, espera 20 s. |
| `RENOVACAO_FRETE_LIGADA` | `sim` | `nao` só em testes e manutenção. Só o worker. |
| `RENOVACAO_FRETE_CRON` | `0 3 * * *` | Fuso de São Paulo. Só o worker. |

Em produção o sandbox não vale, salvo com `PERMITIR_ADAPTADORES_FALSOS=sim` (compose local).

## Cotação (fatia 8c)
`CotacaoFreteService` (`apps/api/src/modules/frete/cotacao-frete.service.ts`) atende a rota `POST /vitrine/frete/cotacao` e o checkout.
- **Corpo enviado:** `from.postal_code` (CEP do remetente da loja), `to.postal_code` e `products[]` com `id` (a variação), medidas em cm arredondadas para cima a partir dos mm, peso em kg (`pesoG / 1000`), `insurance_value` (o preço efetivo unitário, em reais) e `quantity`. O Melhor Envio monta os pacotes.
- **Resposta:** usa `custom_price` e `custom_delivery_time` (com as regras da conta do lojista). Serviço com `error` sai da lista; serviço fora do formato também, com aviso no log só com os caminhos dos campos. O preço aceita texto (`"37.79"`) ou número, convertido para centavos sem ponto flutuante. Os `packages` viram os volumes da foto do pedido (`pedidos.frete`), para a etiqueta (8d).
- **Ordem e prazo:** todos os serviços que atendem, do mais barato ao mais caro (empate: menor prazo). Os "dias para postar" da loja (0 a 30) somam ao prazo de toda opção, inclusive a de contingência.
- **Cache:** 10 min no Redis, em `tenant:{loja}:frete-cotacao:{sha256}` da integração, origem, destino, dias para postar e itens (variação, quantidade, preço e medidas). Guarda o sucesso, inclusive a lista vazia; nunca a contingência. O que sai do cache passa de novo pelo schema.
- **Disjuntor:** depois de erro que pode passar (tempo esgotado, rede, 5xx, 429, resposta inválida) ou de `credenciais_invalidas`, `tenant:{loja}:frete-disjuntor` fica 30 s no ar e a cotação vai direto para a contingência.
- **Recusa do pedido (4xx, `requisicao_recusada`):** o Melhor Envio não aceita aquele CEP ou pacote. Vira lista vazia ("Não entregamos neste CEP"), sem contingência, sem cache e sem disjuntor: senão o comprador poderia provocar a recusa (quantidade absurda) para pagar o valor fixo.
- **Teto por loja:** até 600 chamadas que de fato chegam ao provedor a cada 15 min (acertos de cache não contam). Acima disso, contingência sem abrir o disjuntor, para quem varia CEP e carrinho não esgotar a cota da loja.
- **Falha:** com contingência na loja, uma opção `contingencia` ("Entrega padrão", valor e prazo da loja); sem ela, 503 `{ motivo: 'frete_indisponivel' }`. Variação sem peso ou medida e loja sem remetente também caem aqui (problema da loja, não do comprador), sem chamar o provedor.
- **Checkout:** `opcaoFreteId` escolhe a opção (sem ele, a mais barata). O valor vem sempre da cotação feita pela API: id fora da lista, 409 `frete_alterado`; lista vazia, 409 `sem_entrega`.

## Etiqueta (fatia 8d-a)
`EnviosService` (`apps/api/src/modules/frete/envios.service.ts`) e `EtiquetasMelhorEnvio` (`melhor-envio/etiquetas-melhor-envio.ts`). Rotas do painel com `envios.gerir` (dono e gerente): `POST /painel/pedidos/:id/envio` (202), `/envio/opcoes`, `/envio/impressao` e `/envio/cancelar` (202). As opções trazem só os serviços que devolvem pacotes (sem volumes, a compra recusa com `servico_indisponivel`) e só os campos do contrato.
- **Uma etiqueta por volume:** um `POST /api/v2/me/cart` por volume (Correios, J&T e Loggi não aceitam vários volumes num item do carrinho). `service` é o id do serviço; `from` vem dos dados de envio da loja (CPF em `document`, CNPJ em `company_document`; `state_register` só com NF-e e CNPJ); `to`, do pedido (nome, CPF, telefone, e-mail e endereço); `products`, os itens do volume (nome da foto do item, quantidade e preço unitário); `volumes`, as medidas do pacote cotado; `options.insurance_value`, o valor declarado do volume. NF-e: `invoice.key` e `non_commercial: false`; declaração de conteúdo: sem `invoice` e `non_commercial: true`. `options.platform` é o nome da plataforma e `options.tags` leva `<loja>:<envio>:<volume>` (a 8e acha a etiqueta por ela).
- **Serviço e volumes:** os da foto do frete do pedido, quando o provedor é o da integração ativa e não foi contingência. Senão (contingência, pedido anterior à 8c, provedor trocado), o lojista escolhe o serviço numa cotação nova com os itens do pedido e paga o preço dela. Serviço sem `packages` não gera etiqueta (409 `servico_indisponivel`).
- **Compra (worker, evento `envio.solicitado`):** para cada etiqueta, em ordem: carrinho (o id é gravado logo em seguida, numa transação própria), `GET /api/v2/me/orders/{id}`, `POST /shipment/checkout` só se não está paga, consulta de novo, `POST /shipment/generate` só se não está gerada, consulta de novo. **Nunca compra sem consultar antes**: resposta perdida na compra não compra de novo. Trava por envio no Redis (2 min) e marca (instante do pedido) no evento: evento repetido ou de uma tentativa anterior não age.
- **Resposta perdida no carrinho:** o item fica no carrinho do lojista sem pagar e a repetição cria outro. Aceito: não custa nada e o lojista pode apagar no Melhor Envio.
- **Falha definitiva** (saldo insuficiente, dados recusados): antes de marcar `falhou`, a etiqueta em curso é consultada e o estado real é gravado (uma recusa como "já paga" não diz a verdade). As pagas continuam pagas. Tentar de novo retoma o mesmo envio sempre que alguma etiqueta já está no provedor (no carrinho ou paga), com documento e serviço iguais; só sem nenhuma o envio é trocado por um novo.
- **Trava do envio:** 2 min, renovada (Lua conferindo o dono) antes de cada carrinho, compra e geração, junto com a conferência de que o envio ainda está `solicitado` com a mesma marca. O id do carrinho só é gravado se a etiqueta ainda não tem um. Trava perdida ou envio mudado: para antes de pagar e a fila repete.
- **Volume com etiqueta cancelada fora da plataforma:** a compra marca a etiqueta `cancelada` e o envio `falhou` (`etiqueta_cancelada`); a nova tentativa é recusada (409 `envio_existente`) e o lojista cancela o envio inteiro antes de comprar de novo.
- **Cancelamento (evento `envio.cancelamento_solicitado`):** para cada etiqueta no provedor (no carrinho ou paga), consulta; não paga segue (nada a cancelar), já cancelada segue, postada recusa; senão `POST /shipment/cancel` (`reason_id: "2"`) e consulta. Todas canceladas: `cancelado` (o pedido compra de novo). Recusa (422 ou já postada): o envio volta ao estado das etiquetas com `cancelamento_recusado`. Resposta 2xx sem confirmação na consulta: a fila repete (e a varredura conclui em 15 min). O saldo volta à carteira em até 12 h (documentação).
- **Impressão:** `POST /shipment/print` (`mode: private`) pedida na hora; a URL só é aceita se for do host do ambiente da integração e nunca é guardada.
- **Rede de segurança:** a cada 5 min (fila `renovacao-frete`, scheduler `varrer-envios`), envios em compra ou cancelamento há mais de 15 min são só consultados: o que o provedor diz é gravado; sem conclusão, `falhou` (ou volta) com `sem_confirmacao`.
- **Dados pessoais:** só vão ao Melhor Envio. Evento com id e marca; auditoria e log só com códigos; a chave da NF-e volta ao painel só com os 4 últimos dígitos.
- **Falso:** o frete falso não gera etiqueta (estado em memória não serve com réplicas); a demonstração local usa o servidor falso dos testes (`apps/api/test/apoio/melhor-envio-falso.ts`): `pnpm --filter @ecommerce/api demo:melhor-envio` sobe-o na porta `DEMO_MELHOR_ENVIO_PORTA` (padrão 3998) e escreve as variáveis para o `apps/api/.env`. A autorização volta ao painel sem tela, a impressão abre uma página de demonstração e o terminal aceita `saldo N`, `saldo livre`, `recusar-cancelamento sim|nao` e `volumes N` (o PAC passa a cotar N volumes; CEP já cotado fica no cache). Para o rastreio, `etiquetas` lista as etiquetas, e `postar [id]`, `entregar [id]`, `nao-entregar [id]` e `cancelar-por-fora [id]` mudam a situação e enviam o webhook assinado à API em `DEMO_API_URL` (padrão `http://localhost:3000`); sem id, valem para todas as que podem mudar. Reiniciar apaga etiquetas e tokens: conecte de novo no painel. Só desenvolvimento (fica em `test/`, fora do build).

## Rastreio (fatia 8e)
`WebhooksFreteService`, `RastreioEnviosService` e `EnvioRastreioConsumidor` (`apps/api/src/modules/frete/`). O estado só vem da consulta (`GET /api/v2/me/orders/{id}`), nunca do aviso.
- **Webhook:** `POST /webhooks/frete/melhor_envio`, um por aplicativo, sem loja no caminho. `X-ME-Signature` = HMAC-SHA256 do corpo com o segredo do aplicativo, em base64, conferido em tempo constante com o segredo de cada ambiente que vale aqui, antes de tocar no banco ou no Redis.
- **Assinatura inválida:** 401, e 429 acima de 30 por IP em 15 min. O teto conta só as inválidas: os avisos vêm todos dos mesmos IPs, sem lista publicada.
- **Assinado, mas sem utilidade:** 200 sem gravar. Vale para corpo desconhecido (o teste do cadastro), evento fora de `posted`, `delivered`, `undelivered` e `cancelled`, `tag` ausente e etiqueta que não existe na loja da `tag` com o mesmo envio, volume e id.
- **Aceito:** `webhooks_recebidos` (uma vez por etiqueta e evento, só com o aviso normalizado) e `envio.rastreio_notificado` no outbox, na mesma transação.
- **Estados:** a etiqueta só avança: `gerada` → `postada` → `nao_entregue` → `entregue`. Postada ignora cancelamento. Pausada, suspensa ou status desconhecido não mudam nada. O envio segue as etiquetas: `entregue` só com todas entregues.
- **Cancelada fora da plataforma:** todas, o envio vira `cancelado` e o pedido pode comprar de novo; parte, com nenhuma postada, `falhou`; parte, com outra postada, o envio segue. Nos dois últimos fica `etiqueta_cancelada` em `erroCodigo`.
- **Código:** `tracking` ou, sem ele, `self_tracking`. Um código gravado nunca é apagado. O link (`melhorrastreio.com.br`) é montado por nós; o `tracking_url` do aviso não é usado.
- **Reconsulta:** a cada 30 min (`varrer-rastreio`, fila `renovacao-frete`), os envios em trânsito sem consulta há 24 h e pedidos há menos de 60 dias, até 100 por loja por rodada (a cota é a mesma da cotação do checkout). Usa a integração do provedor do envio, ativa ou não.
- **Comprador:** a resposta do pedido ganha `envio` a partir da postagem, só com situação, transportadora e códigos. A página do pedido na loja mostra o bloco "Entrega" com os links.
- **Painel:** código como link por volume, aviso dos volumes que falta postar, selo da etiqueta e caixa "Só a enviar" na lista (`aEnviar=true`).

### Cadastrar o webhook
Na Área Dev do Melhor Envio, em **cada** aplicativo (sandbox e produção): `<API_URL_PUBLICA>/webhooks/frete/melhor_envio`. No sandbox com a API local, exige um túnel https. Sem o cadastro, só a reconsulta diária atualiza os envios.

## Criar o aplicativo
1. Crie uma conta no ambiente (o sandbox tem conta separada da de produção).
2. Cadastre o aplicativo da plataforma, com a URL de retorno `${PAINEL_URL}/integracoes/melhor-envio/retorno`. Ela precisa ser idêntica à que a API manda.
3. Defina as variáveis na API **e no worker** e reinicie os dois.

## A conferir no sandbox
- **URL de retorno em `http://localhost`:** a documentação não diz se aceita. Se não aceitar, o teste local precisa de um túnel com https.
- **Formato do `/oauth/token`:** a referência mostra JSON, mas a introdução diz que as rotas de OAuth são exceção ao cabeçalho JSON. A API manda JSON.
- **Rotação do `refresh_token`:** se ele muda a cada renovação e a resposta se perde (queda ou tempo esgotado), o token guardado já não vale e o lojista precisa conectar de novo.
- **Códigos de recusa:** o que vem com o código vencido e com o `refresh_token` revogado ou vencido.
- **Recusa pelo lojista:** o que volta na URL de retorno quando ele não autoriza (a página trata qualquer `error` como recusa).
- **Revogar:** se há como a plataforma revogar a autorização do lado deles ao desconectar.
- **Teste de conexão:** se a cotação de exemplo responde 200 numa conta nova.
- **`custom_price`:** se vem como texto ou número (a API aceita os dois), e se o `id` do produto aceita UUID.
- **CEP inexistente:** que erro vem (hoje um 4xx vira "Não entregamos neste CEP").
- **Mais de 100 unidades de um produto:** relatos no fórum dizem que todos os serviços voltam com `error`; a loja veria "Não entregamos neste CEP".
- **Saldo insuficiente (8d):** o status e o corpo da recusa do `/shipment/checkout`. Hoje qualquer 4xx cujo texto fale de saldo vira `saldo_insuficiente`; o resto, `requisicao_recusada`.
- **`tags` e `platform` (8d):** se o carrinho aceita o formato e se a tag volta no webhook de rastreio (8e).
- **Um volume por item do carrinho (8d):** se muda o preço nas transportadoras que aceitam vários volumes juntos, comparado à cotação.
- **Id do carrinho:** a documentação mostra número no exemplo; na prática vem UUID (a API aceita os dois).
- **Impressão `private`:** se abre para o lojista logado no Melhor Envio, e se o host da URL é o mesmo da API em produção (`melhorenvio.com.br`).
- **Status do `GET /orders/{id}`:** a lista completa (a API usa as datas `paid_at`, `generated_at`, `posted_at` e `canceled_at` e os status `paid`, `released`, `posted`, `delivered`, `undelivered` e `canceled`).
- **Teste do cadastro do webhook (8e):** se a requisição de teste vem assinada. Se não vier, respondemos 401 e o Melhor Envio recusa a URL (`E-WBH-0002`): será preciso tratar esse caso.
- **Assinatura do webhook (8e):** base64, pelo exemplo da documentação (44 caracteres terminando em `=`); a página não diz.
- **`delivered_at` e `self_tracking` no `GET /orders/{id}` (8e)**, e se o link do Melhor Rastreio abre com os nossos códigos.
- **Etiqueta vencida (`expired_at`, 8e):** nada muda sozinho; o lojista cancela pelo painel.
