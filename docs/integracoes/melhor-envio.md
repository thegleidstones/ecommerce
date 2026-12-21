# Melhor Envio (frete)

Adaptador de `ProvedorFrete` para o Melhor Envio (`apps/api/src/modules/frete/melhor-envio/`). A etapa 5, fatia 8a, entregou a conexão da conta do lojista (OAuth), o teste de conexão e a renovação dos tokens; a 8b, as telas no painel e a ação de desconectar. Cotação real, etiqueta e rastreio ficam nas fatias 8c a 8e. Decisões em `docs/decisoes/0009-frete.md`. Documentação oficial: docs.melhorenvio.com.br, lida em 21/12/2026.

**Nada aqui foi conferido contra o Melhor Envio real.** Os testes usam um servidor falso (`apps/api/test/apoio/melhor-envio-falso.ts`). As dúvidas estão em "A conferir no sandbox".

## Como funciona
1. O dono pede a autorização (`POST /painel/integracoes/frete/melhor_envio/autorizar`, com o ambiente). A API devolve a página do Melhor Envio.
2. Ele entra na própria conta e autoriza o aplicativo da plataforma.
3. O Melhor Envio volta para `${PAINEL_URL}/integracoes/melhor-envio/retorno` com `code` e `state` (ou `error`, se o lojista recusar). A página tira os valores da URL antes de carregar a sessão e não manda referrer.
4. O painel manda os dois para `POST .../melhor_envio/concluir`. A API confere o `state`, troca o código pelos tokens e os guarda cifrados. A integração fica `nao_testada` e inativa.
5. O dono testa a conexão. O teste é uma cotação com o pacote de exemplo da documentação, sem dado pessoal.
6. Ativar exige o teste `ok` e os dados de envio (409 `remetente_incompleto`); mesmo com os dois, responde 409 `cotacao_indisponivel` até a fatia 8c.
7. Desconectar (`POST .../melhor_envio/desconectar`) apaga os tokens e o vencimento guardados aqui e desativa. **Não revoga a autorização na conta do lojista no Melhor Envio.**

| O que a API usa | Rota do Melhor Envio |
|---|---|
| Página de autorização | `GET /oauth/authorize` |
| Trocar o código e renovar os tokens | `POST /oauth/token` |
| Teste de conexão | `POST /api/v2/me/shipment/calculate` |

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
