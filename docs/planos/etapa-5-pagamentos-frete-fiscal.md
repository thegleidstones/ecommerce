# Plano da Etapa 5: pagamentos, frete e fiscal

Data: 17/12/2026. Situação: **fatias 1, 2, 3a e 3b feitas** (17/12/2026). Base: ARQUITETURA §8 (introdução) e §8.2–8.4, skill `novo-adaptador-integracao`, decisões 0006 (pagamento falso) e 0008 (integrações por loja).

Decidido com o usuário em 17/12/2026: a etapa começa pela base de integrações por loja (ainda com o provedor falso); o primeiro gateway real é o **Asaas** (chave de API); os testes automáticos usam um servidor falso do Asaas.

Decidido com o usuário em 17/12/2026 (revisão da fatia 3): dividir em **3a** (preparação, sem provedor novo) e **3b** (adaptador Asaas); o webhook do Asaas é **criado automaticamente pela API** na conta do lojista; já existe conta de sandbox do Asaas (a 3b terá um teste manual opcional, com a chave só no `.env` local).

Decidido com o usuário em 17/12/2026 (planejamento da 3b): dividir o Asaas em **3b** (adaptador, cobrança e consulta; webhook responde 401) e **3c** (webhook). `API_URL_PUBLICA` será obrigatória só em produção (fora dela, sem a variável, o teste de conexão confere a chave e não cria o webhook); o túnel (ex.: cloudflared) é opcional, só para testar o webhook de verdade. O Asaas fica fora de produção até a 3c.

## Divisão

1. **Fatia 1 (feita):** integrações por loja na API: tabela `integracoes_loja`, credenciais cifradas, provedor resolvido por loja, rotas do painel, teste de conexão pela fila. Só API e testes (e o aviso `pagamento_indisponivel` na loja). Plano: `etapa-5-fatia-1-integracoes.md`; decisão 0008.
2. **Fatia 2 (feita):** tela "Integrações" no painel (conectar, testar, ativar, desativar), só para o dono. Só painel e docs. Plano: `etapa-5-fatia-2-tela-integracoes.md`.
3. **Fatia 3a (feita):** preparação para o Asaas: cliente (nome, CPF, e-mail) na cobrança, rota genérica do webhook com tetos no Redis antes do banco (M2 da 0008), `erroCodigo` normalizado no contrato e teto do teste de conexão. Plano: `etapa-5-fatia-3a-preparacao-asaas.md`.
4. **Fatia 3b (feita):** adaptador Asaas, Pix, **sem webhook**: `asaas` no contrato e no CHECK (migração `0020_integracoes_asaas`); credencial = chave de API (dica com o fim) mais o token do webhook gerado pela API e guardado cifrado; ambientes `https://api-sandbox.asaas.com/v3` e `https://api.asaas.com/v3` (confirmada na doc); cliente buscado por CPF antes de criar, com notificações do Asaas desligadas; cobrança `billingType: PIX` com `externalReference` = chave de idempotência e busca por ela antes de criar; `pixQrCode` validado como BR Code; mapa de status; erros normalizados sem `cause` (B2 da 0008); servidor falso do Asaas nos testes; `docs/integracoes/asaas.md`. A confirmação vem da consulta que a expiração já faz. Plano: `etapa-5-fatia-3b-adaptador-asaas.md`.
5. **Fatia 3c:** webhook do Asaas criado automaticamente no teste de conexão (`authToken` = token guardado, só os eventos necessários), validação do `asaas-access-token` em tempo constante, IPs oficiais fora do balde global de falhas (A1 da 0008), cache negativo de "loja sem integração", `API_URL_PUBLICA` e teste manual do webhook com túnel. **O Asaas não é ativado em produção antes da 3c.**
6. **Depois (planejar quando chegar):** cartão no Asaas (tokenização, CSP do grupo `(checkout)`), Turnstile real, conciliação e estorno das divergências, Melhor Envio (frete, entra como categoria `frete` na mesma tabela), fiscal (NF-e, skill `checklist-fiscal-nfe`). Mercado Pago (OAuth) depois do Asaas.
