# Plano da Etapa 5: pagamentos, frete e fiscal

Data: 17/12/2026. Situação: **fatias 1, 2 e 3a feitas** (17/12/2026). Base: ARQUITETURA §8 (introdução) e §8.2–8.4, skill `novo-adaptador-integracao`, decisões 0006 (pagamento falso) e 0008 (integrações por loja).

Decidido com o usuário em 17/12/2026: a etapa começa pela base de integrações por loja (ainda com o provedor falso); o primeiro gateway real é o **Asaas** (chave de API); os testes automáticos usam um servidor falso do Asaas.

Decidido com o usuário em 17/12/2026 (revisão da fatia 3): dividir em **3a** (preparação, sem provedor novo) e **3b** (adaptador Asaas); o webhook do Asaas é **criado automaticamente pela API** na conta do lojista; já existe conta de sandbox do Asaas (a 3b terá um teste manual opcional, com a chave só no `.env` local).

## Divisão

1. **Fatia 1 (feita):** integrações por loja na API: tabela `integracoes_loja`, credenciais cifradas, provedor resolvido por loja, rotas do painel, teste de conexão pela fila. Só API e testes (e o aviso `pagamento_indisponivel` na loja). Plano: `etapa-5-fatia-1-integracoes.md`; decisão 0008.
2. **Fatia 2 (feita):** tela "Integrações" no painel (conectar, testar, ativar, desativar), só para o dono. Só painel e docs. Plano: `etapa-5-fatia-2-tela-integracoes.md`.
3. **Fatia 3a (feita):** preparação para o Asaas: cliente (nome, CPF, e-mail) na cobrança, rota genérica do webhook com tetos no Redis antes do banco (M2 da 0008), `erroCodigo` normalizado no contrato e teto do teste de conexão. Plano: `etapa-5-fatia-3a-preparacao-asaas.md`.
4. **Fatia 3b:** adaptador Asaas, Pix: `provedor: 'asaas'` no contrato e no CHECK (migração); credencial = chave de API (dica com o fim); ambientes `https://api-sandbox.asaas.com/v3` e produção (a confirmar); cliente buscado por CPF antes de criar (a API aceita duplicados), com notificações do Asaas desligadas; cobrança `billingType: PIX` com `externalReference` = chave de idempotência e busca por ela antes de criar (sem cabeçalho de idempotência); `GET /payments/{id}/pixQrCode` (`payload` validado como BR Code); status (`RECEIVED`/`CONFIRMED` → pago; `REFUNDED`… → estornado); teste de conexão + criação automática do webhook (`POST /v3/webhooks` com `authToken` gerado por nós e guardado cifrado; precisa de `API_URL_PUBLICA`); validação pelo cabeçalho `asaas-access-token` em tempo constante (cabeçalho no `redact`); servidor falso do Asaas nos testes; teste manual no sandbox; `docs/integracoes/asaas.md`.
5. **Depois (planejar quando chegar):** cartão no Asaas (tokenização, CSP do grupo `(checkout)`), Turnstile real, conciliação e estorno das divergências, Melhor Envio (frete, entra como categoria `frete` na mesma tabela), fiscal (NF-e, skill `checklist-fiscal-nfe`). Mercado Pago (OAuth) depois do Asaas.
