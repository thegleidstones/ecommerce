# Plano da Etapa 5: pagamentos, frete e fiscal

Data: 17/12/2026. Situação: **fatias 1 e 2 feitas** (17/12/2026). Base: ARQUITETURA §8 (introdução) e §8.2–8.4, skill `novo-adaptador-integracao`, decisões 0006 (pagamento falso) e 0008 (integrações por loja).

Decidido com o usuário em 17/12/2026: a etapa começa pela base de integrações por loja (ainda com o provedor falso); o primeiro gateway real é o **Asaas** (chave de API); ainda não há conta de sandbox (os testes usam respostas gravadas e um servidor falso do Asaas).

## Divisão

1. **Fatia 1 (feita):** integrações por loja na API: tabela `integracoes_loja`, credenciais cifradas, provedor resolvido por loja, rotas do painel, teste de conexão pela fila. Só API e testes (e o aviso `pagamento_indisponivel` na loja). Plano: `etapa-5-fatia-1-integracoes.md`; decisão 0008.
2. **Fatia 2 (feita):** tela "Integrações" no painel (conectar, testar, ativar, desativar), só para o dono. Só painel e docs. Plano: `etapa-5-fatia-2-tela-integracoes.md`.
3. **Fatia 3:** adaptador Asaas, Pix (cobrança, consulta, webhook com o token da conta, BR Code), com servidor falso do Asaas nos testes. Credencial: chave de API (dica com o fim da chave).
4. **Depois (planejar quando chegar):** cartão no Asaas (tokenização, CSP do grupo `(checkout)`), Turnstile real, conciliação e estorno das divergências, Melhor Envio (frete, entra como categoria `frete` na mesma tabela), fiscal (NF-e, skill `checklist-fiscal-nfe`). Mercado Pago (OAuth) depois do Asaas.
