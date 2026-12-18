# Etapa 5, fatia 4b: cartão pela fatura hospedada (loja e painel)

Data: 18/12/2026. Depende da 4a (`etapa-5-fatia-4a-cartao-fatura.md`), que traz o contrato, o banco e a API. Plano geral: `etapa-5-pagamentos-frete-fiscal.md`.

## Contexto
Decidido com o usuário em 18/12/2026: cartão pela **fatura hospedada** do Asaas (`invoiceUrl`, escopo PCI SAQ-A), **só à vista**. Depois da 4a, a API aceita cartão quando a integração ativa o habilita, e a resposta do pedido traz `urlPagamento`. Falta a loja deixar o comprador escolher cartão e pagar, e o painel deixar o dono habilitar as formas de pagamento.

Hoje, na loja, `METODOS_DISPONIVEIS = ['pix']` e o "Escolha o Pix" fica forçado em `lib/checkout.ts`.

## O que entra

**Loja**
- `(checkout)/checkout/page.tsx` e `lib/checkout.ts`: os métodos vêm da API. Usar a resposta pública que o checkout já lê, ou um campo `metodosPagamento` na configuração pública da loja, invalidado no cache do Redis quando a integração ou os métodos mudam. Sai o "Escolha o Pix" forçado.
- `pedido/[id]/page.tsx` e `lib/pedido.ts`: novo estado `fatura`, com o botão "Pagar com cartão" que abre a `urlPagamento` em nova aba (`target="_blank" rel="noopener noreferrer"`, sem mudança na CSP). A página continua atualizando o status. No falso, o botão "Simular pagamento".

**Painel:** na tela "Integrações", caixas de "Formas de pagamento aceitas" (Pix e Cartão) no cartão do provedor, só para o dono, com o aviso de que a conta do Asaas precisa ter cartão liberado.

## Fora do escopo (registrar como pendências)
Parcelamento, checkout transparente, Turnstile real, estorno pelo painel, conciliação diária.

## Verificação
1. Skill `docker-subir-etapa`.
2. `pnpm turbo run lint typecheck test --filter=...[origin/main]`.
3. Preview da loja (`apps/loja`) com a semente (Aurora, falso com cartão habilitado), checkout com cartão, página do pedido com "Simular pagamento" levando a confirmado, e screenshot.
4. Teste manual opcional no sandbox do Asaas (chave só no `.env` local): pagar a `invoiceUrl` com o cartão de teste do Asaas.
5. Agente `seguranca-revisor` antes do commit, depois a skill `docker-parar-tudo`.
