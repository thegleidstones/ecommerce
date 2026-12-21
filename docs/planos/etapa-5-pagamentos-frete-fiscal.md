# Plano da Etapa 5: pagamentos, frete e fiscal

Data: 17/12/2026. Situação: **fatias 1, 2, 3a, 3b (17/12/2026), 3c, 4a e 4b (18/12/2026) feitas; 5a, 5b, 6a, 6b e 7 feitas (7 em 21/12/2026); frete: 8a feita em 21/12/2026, próxima 8b (`etapa-5-frete-melhor-envio.md`)**. Base: ARQUITETURA §8 (introdução) e §8.2–8.4, skill `novo-adaptador-integracao`, decisões 0006 (pagamento falso) e 0008 (integrações por loja).

Decidido com o usuário em 17/12/2026: a etapa começa pela base de integrações por loja (ainda com o provedor falso); o primeiro gateway real é o **Asaas** (chave de API); os testes automáticos usam um servidor falso do Asaas.

Decidido com o usuário em 17/12/2026 (revisão da fatia 3): dividir em **3a** (preparação, sem provedor novo) e **3b** (adaptador Asaas); o webhook do Asaas é **criado automaticamente pela API** na conta do lojista; já existe conta de sandbox do Asaas (a 3b terá um teste manual opcional, com a chave só no `.env` local).

Decidido com o usuário em 17/12/2026 (planejamento da 3b): dividir o Asaas em **3b** (adaptador, cobrança e consulta; webhook responde 401) e **3c** (webhook). `API_URL_PUBLICA` será obrigatória só em produção (fora dela, sem a variável, o teste de conexão confere a chave e não cria o webhook); o túnel (ex.: cloudflared) é opcional, só para testar o webhook de verdade. O Asaas fica fora de produção até a 3c.

## Divisão

1. **Fatia 1 (feita):** integrações por loja na API: tabela `integracoes_loja`, credenciais cifradas, provedor resolvido por loja, rotas do painel, teste de conexão pela fila. Só API e testes (e o aviso `pagamento_indisponivel` na loja). Plano: `etapa-5-fatia-1-integracoes.md`; decisão 0008.
2. **Fatia 2 (feita):** tela "Integrações" no painel (conectar, testar, ativar, desativar), só para o dono. Só painel e docs. Plano: `etapa-5-fatia-2-tela-integracoes.md`.
3. **Fatia 3a (feita):** preparação para o Asaas: cliente (nome, CPF, e-mail) na cobrança, rota genérica do webhook com tetos no Redis antes do banco (M2 da 0008), `erroCodigo` normalizado no contrato e teto do teste de conexão. Plano: `etapa-5-fatia-3a-preparacao-asaas.md`.
4. **Fatia 3b (feita):** adaptador Asaas, Pix, **sem webhook**: `asaas` no contrato e no CHECK (migração `0020_integracoes_asaas`); credencial = chave de API (dica com o fim) mais o token do webhook gerado pela API e guardado cifrado; ambientes `https://api-sandbox.asaas.com/v3` e `https://api.asaas.com/v3` (confirmada na doc); cliente buscado por CPF antes de criar, com notificações do Asaas desligadas; cobrança `billingType: PIX` com `externalReference` = chave de idempotência e busca por ela antes de criar; `pixQrCode` validado como BR Code; mapa de status; erros normalizados sem `cause` (B2 da 0008); servidor falso do Asaas nos testes; `docs/integracoes/asaas.md`. A confirmação vem da consulta que a expiração já faz. Plano: `etapa-5-fatia-3b-adaptador-asaas.md`.
5. **Fatia 3c (feita):** webhook do Asaas criado automaticamente no teste de conexão (`authToken` = token guardado, só os 5 eventos de cobrança), validação do `asaas-access-token` em tempo constante, IPs oficiais fora do balde global de falhas (A1 da 0008), cache negativo de "loja sem integração", `API_URL_PUBLICA` e `IPS_WEBHOOK_ASAAS`. Decidido com o usuário em 17/12/2026: **`PERMITIR_ASAAS_EM_PRODUCAO` removida** (o Asaas vale em produção; o sandbox continua só onde os falsos valem) e **sem e-mail** no webhook (a doc lista o campo como obrigatório no `POST`: dúvida em `docs/integracoes/asaas.md`). O teste manual com túnel fica para o usuário. Plano: `etapa-5-fatia-3c-webhook-asaas.md`.
6. **Fatia 4 (planejada e feita em 18/12/2026, 4a e 4b):** cartão no Asaas pela **fatura hospedada** (`invoiceUrl`: o comprador paga na página do Asaas, nenhum dado de cartão passa por nós, escopo PCI SAQ-A), **só à vista**. Decidido com o usuário em 18/12/2026: o checkout transparente fica descartado por ora (o Asaas não tokeniza no navegador e a doc recomenda SAQ-D), e com ele a CSP do grupo `(checkout)` deixa de ser necessária. Dividida em **4a** (contrato, banco e API: `urlPagamento`, `metodos` por integração, `cancelarCobranca` na expiração; plano `etapa-5-fatia-4a-cartao-fatura.md`) e **4b** (loja e painel: formas de pagamento lidas pela loja em `GET /vitrine/pagamento`, sem cache; botão "Pagar com cartão" na página do pedido; caixas de formas aceitas no painel; plano `etapa-5-fatia-4b-cartao-telas.md`).
7. **Fatias 5 a 7, pendências de pagamento** (decidido com o usuário em 18/12/2026, nesta ordem): **5a** estorno dos pagamentos divergentes no contrato, banco e API (plano `etapa-5-fatia-5a-estorno-divergentes.md`); **5b** o mesmo no painel (selo "a devolver" e botão "Devolver ao comprador", só do dono; plano `etapa-5-fatia-5b-estorno-painel.md`, feita em 18/12/2026); **6** conciliação diária com o Asaas, dividida em **6a** (contrato, banco, API e worker: listagem por janela de 30 dias, pago tardio, sobra Pix, duplicata, estorno feito no Asaas e chargeback; plano `etapa-5-fatia-6a-conciliacao.md`, feita em 18/12/2026) e **6b** (painel: selos "Contestado" e "Estornado no provedor", aviso e filtro; plano `etapa-5-fatia-6b-conciliacao-painel.md`, feita em 18/12/2026); **7** Turnstile real no checkout (plano `etapa-5-fatia-7-turnstile.md`, feita em 21/12/2026). Cancelar pedido pago com estorno e devolução do estoque fica para depois desta frente. A 6 e a 7 ganham plano próprio quando chegarem.
8. **Fatias 8a a 8e, frete com o Melhor Envio** (plano geral `etapa-5-frete-melhor-envio.md`): **8a** base do frete na API: integração por loja, conexão OAuth, renovação dos tokens e dados de envio (plano `etapa-5-fatia-8a-base-frete.md`; decisão 0009; feita em 21/12/2026). As demais seguem o plano geral.
9. **Depois (planejar quando chegar):** pendências que saíram da fatia 4: parcelamento no cartão, checkout transparente, `callback.successUrl` da fatura (exige domínio cadastrado na conta do lojista), estorno pelo painel. Também: Turnstile real (protege a criação de pedidos, não a página do Asaas), conciliação diária e estorno das divergências, fiscal (NF-e, skill `checklist-fiscal-nfe`). Mercado Pago (OAuth) depois do Asaas.

## Roteiro das próximas etapas (21/12/2026)

| Ordem | Etapa | Por que aqui | Depende de você |
|---|---|---|---|
| 1 | **Fatia 7: Turnstile**, feita (`etapa-5-fatia-7-turnstile.md`) | Trava de abertura do checkout | Criar o widget na Cloudflare (só para produção) |
| 2 | **Frete: Melhor Envio** (8a, a base, feita; depois telas, cotação, etiqueta e rastreio) | A produção recusa o frete falso, o único que existe | Conta e aplicativo no sandbox do Melhor Envio |
| 3 | **E-mail transacional** | Comprador e lojista não são avisados de nada; falta redefinir senha | Escolher o provedor |
| 4 | **Cancelar pedido pago** (estorno e devolução do estoque) | Fecha a frente de pagamentos | — |
| 5 | **Fiscal: NF-e** | Obrigação do MVP | Escolher a API fiscal; contador valida as regras |
| 6 | **Painel Master**, com acesso assistido e problemas do outbox | `apps/master` ainda não existe | — |
| 7 | **Pixel e GA4 com consentimento; observabilidade; infra dos pilotos** | Últimos itens antes dos pilotos | AWS ou GCP; textos jurídicos (LGPD) |

As posições 3 a 7 são recomendação, ainda não decididas. Mercado Pago (OAuth) é o segundo gateway do MVP e cabe depois da 4.

**Paralelos:**
- `main` está 42 commits atrás de `gleidson` e parada no commit inicial. O CI só roda em PR ou push na `main`: convém abrir um PR antes do frete. Há 1 commit local sem push.
- Conferir no sandbox do Asaas as dúvidas de `docs/integracoes/asaas.md` (e-mail do webhook, hosts da fatura, desfecho do chargeback).
