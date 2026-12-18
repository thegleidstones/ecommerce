# Etapa 5, fatia 4a: cartão no Asaas pela fatura hospedada (contrato, banco e API)

Data: 18/12/2026. Situação: **feita** (18/12/2026). Plano geral: `etapa-5-pagamentos-frete-fiscal.md`. A 4b (loja e painel) está em `etapa-5-fatia-4b-cartao-telas.md`.

## Contexto
A Etapa 5 tem Pix real no Asaas, com webhook (fatias 1 a 3c). Falta cartão para o MVP (ARQUITETURA §8.2). Decidido com o usuário em 18/12/2026:
- **Fatura hospedada** (`invoiceUrl`): o comprador paga na página do Asaas e nenhum dado de cartão passa por nós (escopo PCI SAQ-A). O checkout transparente fica descartado por ora, porque o Asaas não tokeniza no navegador e a doc dele recomenda SAQ-D.
- **Só à vista.** Parcelamento fica para uma fatia seguinte.

Hoje o contrato já aceita `cartao` (`METODOS_PAGAMENTO`, `VALIDADE_RESERVA_MIN.cartao = 15`) e o banco também (`pagamentos_metodo_valido`). O que trava é a API e a loja:
- `checkout.service.ts:135` recusa com `metodo_indisponivel`;
- `CobrancaPedidoConsumidor.prepararCobranca` sai sem cobrar quando não é Pix;
- `MetodoCobranca = 'pix'`;
- na loja, `METODOS_DISPONIVEIS = ['pix']` e o "Escolha o Pix" fica forçado em `lib/checkout.ts`.

Divisão em duas fatias, cada uma com revisão de segurança, testes e commit próprios:
- **4a (este plano):** contrato, banco e API.
- **4b:** loja e painel.

## O que entra

**Contrato** (`packages/contratos/src/pedidos/`, `integracoes/`)
- `pagamentoPedidoSchema` ganha `urlPagamento`. É uma URL https de até 500 caracteres, ou null. É null no Pix e no cartão do falso.
- Novo `metodosPagamentoIntegracaoSchema`, com pelo menos um método. A integração ganha `metodos` na resposta do painel, e há uma rota para alterá-los (abaixo).
- `VALIDADE_RESERVA_MIN.cartao` passa de 15 para 30 min, porque a página externa leva mais tempo.
- `metodo_indisponivel` continua no contrato. Passa a valer quando a integração ativa não aceita o método escolhido.

**Banco:** migração `0021_cartao_fatura` (skill `nova-tabela-multitenant` para a alteração).
- `pagamentos.url_pagamento text null`, com CHECK `metodo = 'cartao' or url_pagamento is null`.
- `integracoes_loja.metodos text[] not null default '{pix}'`, com CHECK de valores em (`pix`, `cartao`) e não vazio. O UPDATE dessa coluna é liberado para o papel `app`.

**Interface do provedor** (`modules/pagamentos/provedor-pagamento.ts`)
- `MetodoCobranca = 'pix' | 'cartao'`.
- `CobrancaCriada` ganha `urlPagamento: string | null`.
- A fábrica declara `metodosSuportados`: Asaas e falso suportam os dois.
- Novo `cancelarCobranca(idExterno): Promise<'cancelada' | 'ja_paga' | 'inexistente'>`, idempotente.

**Adaptador Asaas** (`asaas/provedor-pagamento-asaas.ts`)
- `novaCobranca` com `billingType: 'CREDIT_CARD'` no cartão.
- `cobrancaSchema` passa a ler `invoiceUrl`. Ela é validada como https com host em `ASAAS_HOSTS_FATURA` (variável; padrão `www.asaas.com,sandbox.asaas.com`, a conferir no sandbox). Fora disso, `resposta_invalida`.
- No cartão não há busca de `pixQrCode`.
- A idempotência pela `externalReference` continua. A mesma chave com outro `billingType` resulta em `chave_reutilizada`.
- `cancelarCobranca` = `DELETE /payments/{id}`. Um 404 resulta em `inexistente`. Um 400 leva a uma nova consulta: se estiver paga, `ja_paga`; senão, o erro sobe e a fila repete.
- Sem `callback.successUrl`: a doc exige domínio cadastrado na conta do lojista. A dúvida fica em `docs/integracoes/asaas.md`.

**Falso** (`provedor-pagamento-falso.ts`)
- Cartão sem URL, com `simulavel: true`, reaproveitando `simularPagamento`.
- `cancelarCobranca` marca a cobrança falsa.
- `pagamentoSimulavel()` deixa de exigir `pixCopiaCola`.

**Fluxo**
- **Checkout:** troca a recusa fixa por uma conferência. O método precisa estar nos `metodos` da integração ativa e em `metodosSuportados`; senão, 409 `metodo_indisponivel`. A leitura sai de `IntegracoesLeitura`, sem decifrar, como já faz o `temAtivo`.
- **`CobrancaPedidoConsumidor`:** cobra pelo `pedido.metodo` e grava `url_pagamento`. A validação de BR Code vale só no Pix. A folga é por método (Pix: 3 min; cartão: 0).
- **Expiração (`expiracao-pedidos.service.ts`):** no cartão, quando a consulta diz pendente, chama `cancelarCobranca` antes de expirar. Com `ja_paga`, segue o caminho de pagamento confirmado. Isso fecha a janela em que a fatura continuaria pagável até o fim do dia (`dueDate` é só a data). A chamada fica fora de transação e na fila, como a consulta.
- **Resposta do pedido (`pedidos.service.ts` ~299):** inclui `urlPagamento`.

**Painel (rota):** `PUT /painel/integracoes/pagamento/:provedor/metodos`, com `{ metodos }`.
- Só o dono (`integracoes.gerir`). O método precisa estar em `metodosSuportados` (senão, 400).
- Auditoria `integracao.metodos_alterados`, com a chave `metodos` em `CHAVES_PERMITIDAS`.
- Não exige novo teste de conexão.

**Testes**
- Servidor falso do Asaas (`test/apoio/asaas-falso.ts`): passa a aceitar `CREDIT_CARD`, devolve `invoiceUrl` e responde a `DELETE`, com alavanca para "já paga".
- Unitários: adaptador (cartão, host inválido, cancelar nos três desfechos), consumidor e fábrica.
- e2e em `asaas.e2e.spec.ts` e `cobranca.e2e.spec.ts`:
  - checkout com cartão leva à URL na resposta do pedido;
  - webhook `PAYMENT_CONFIRMED` confirma o pedido;
  - a expiração cancela no Asaas;
  - a expiração com cobrança já paga confirma;
  - método não habilitado resulta em 409;
  - alterar os métodos funciona e é só do dono;
  - isolamento entre lojas (métodos e URL de uma loja não aparecem na outra).

**Docs:** `docs/decisoes/0008-integracoes-pagamentos.md` (seção "Cartão pela fatura hospedada"), `docs/integracoes/asaas.md` e este plano.

## Fora do escopo (registrar como pendências)
Parcelamento, checkout transparente, Turnstile real (não protege a página do Asaas, só a criação de pedidos), estorno pelo painel, conciliação diária.

## Riscos a registrar
- Cartão em análise de risco (`AWAITING_RISK_ANALYSIS`) pode não aceitar `DELETE`. Nesse caso o pedido expira e o pagamento tardio já existente trata a confirmação posterior (nova reserva ou `sem_saldo`).
- Conta do Asaas sem cartão liberado: a criação volta `requisicao_recusada`, e o pedido falha e expira. A 4b mostra o aviso no painel.

## Verificação
1. Skill `docker-subir-etapa` (Postgres pelo Testcontainers e Redis).
2. `pnpm --filter @ecommerce/contratos test`, `pnpm --filter @ecommerce/api test` e `pnpm --filter @ecommerce/api test:e2e` (pagamentos e isolamento).
3. `pnpm turbo run lint typecheck --filter=...[origin/main]`.
4. Agente `seguranca-revisor` antes do commit, depois a skill `docker-parar-tudo`.
