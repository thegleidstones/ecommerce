# Fatia 3b da 4b: página de checkout na loja (plano)

Data: 16/12/2026. Situação: **Implementada** (16/12/2026), com a revisão do `seguranca-revisor` aplicada (nada crítico, alto ou médio; baixos na 0006). Modelo: `docs/planos/etapa-4b-fatia-3a-checkout-api.md`. Decisões em `docs/decisoes/0006-checkout-pedidos.md`.

## Contexto
A 3a (commit `e6b7f36`) entregou a API: `POST /vitrine/frete/cotacao`, `POST /vitrine/checkout` com `Idempotency-Key` e `GET /vitrine/pedidos/:id`. A 3b entrega a página da loja, fecha o achado baixo da 0006 (a chave fora da assinatura) e reserva o lugar do Turnstile. Decidido: o Turnstile real fica para depois. Agora entra só a interface e um verificador falso, recusado em produção sem `PERMITIR_ADAPTADORES_FALSOS=sim`, no mesmo padrão do `PROVEDOR_FRETE`.

## 1. Contrato (contrato primeiro)
- **Assinatura v3** (`packages/contratos/src/vitrine/vitrine.ts`):
  - `PartesAssinaturaVitrine` ganha `idempotencia`, que é o valor do cabeçalho `Idempotency-Key` ou texto vazio, como o carrinho.
  - O texto passa a `vitrine-v3`, com a chave na última linha.
  - O vetor fixo é atualizado no contrato, na loja e na API.
- **`checkoutEntradaSchema`** ganha `verificacaoHumana` opcional (`string`, de 1 a 2048 caracteres, o tamanho máximo de um token do Turnstile).
- Testes em `vitrine.spec.ts` e `pedidos.spec.ts`.

## 2. API
- **`assinatura-vitrine.ts`:**
  - Lê `idempotency-key` e confere o formato com `chaveIdempotenciaSchema`. Formato inválido dá 401, como o token do carrinho.
  - Põe a chave no texto assinado. `OrigemVitrine` ganha `idempotencia`.
- **`guard-vitrine.ts`:** guarda a chave em `requisicao.idempotenciaVitrine`.
- **Decorador `ChaveIdempotencia()`**, no padrão de `TokenCarrinho()`. O `checkout.controller.ts` usa a chave conferida, nunca o cabeçalho cru. Chave ausente continua 400.
- **Verificador humano** (`modules/verificacao-humana/`):
  - Interface `VerificadorHumano` com `verificar(token: string | null, ip: string | null): Promise<boolean>` e o token `VERIFICADOR_HUMANO`.
  - `VerificadorHumanoFalso` sempre aprova. Fica num `VerificacaoHumanaModule`, no padrão do `FreteModule`.
  - Configuração `VERIFICADOR_HUMANO: z.enum(['falso']).default('falso')`. Em produção, o `superRefine` recusa `falso` sem `PERMITIR_ADAPTADORES_FALSOS=sim`. Atualizar o `.env.example` e o compose de réplicas.
- **`CheckoutService.finalizar`:**
  - Chama o verificador depois do limite por IP e da conferência de repetição, e antes da trava e da criação. Repetir a mesma chave não pede outro desafio, porque o token do Turnstile vale uma vez só.
  - Recusa dá 400 com `motivo: 'verificacao_humana'`. O contrato ganha `checkoutRecusaSchema` só se for preciso; senão, mensagem fixa.
  - **`verificacaoHumana` fica fora do `hashCorpo`**: cada tentativa traz um token novo, e a mesma chave daria 422 em toda repetição.
  - Nada do token vai para o log.

## 3. Loja (`apps/loja`)
- **Route groups:**
  - `app/layout.tsx` fica só com `<html>`, `<head>` e as variáveis de `cssDoTema`, com nonce. É ele que segura o `not-found` e o `error` globais.
  - `app/(vitrine)/layout.tsx` traz o cabeçalho, o rodapé e as categorias. As páginas atuais (`/`, `c/`, `p/`, `carrinho/`) mudam para dentro dele, e as URLs ficam iguais.
  - `app/(checkout)/layout.tsx` é mínimo: logo (ou nome) ligado a `/` e o `<main>`. Sem categorias, banner ou seção do tema.
  - `app/(checkout)/checkout/` e `app/(checkout)/pedido/[id]/` ficam nesse grupo.
- **`proxy.ts`:** `Cache-Control: private, no-store` também em `/checkout` e `/pedido`. A regra fica numa função pura, `cachePrivado(caminho)`, com teste. A CSP continua a mesma.
- **`src/lib/api-vitrine.ts`:**
  - `chamarCarrinho` vira um `chamarEscrita` genérico, que devolve status e corpo, assina e manda a `Idempotency-Key`.
  - Novas funções: `cotarFrete(contexto, token, cep)`, `finalizarCompra(contexto, token, chave, entrada)` e `lerPedido(contexto, token, id)`. Cada uma confere a resposta com o schema do contrato.
- **Frete:**
  - A action `definirCepAcao` valida com `cepSchema` e grava o cookie `HttpOnly` (`__Host-checkout-cep` em produção, `checkout-cep` em dev), com `SameSite=Lax`, `Path=/` e `Max-Age` de 1 h. Depois redireciona para `/checkout`. O CEP nunca vai na URL.
  - A página lê o cookie, cota (`cotarFrete`) e mostra o frete e o total: o subtotal do carrinho mais a primeira opção.
- **Página `/checkout`:**
  - É um Server Component. Sem token ou com o carrinho vazio, vai para `/carrinho`.
  - Mostra o resumo dos itens, o formulário do CEP e, depois de cotar, o formulário de compra.
  - O formulário de compra é um componente de cliente com `useActionState(finalizarCompraAcao, estadoInicial)`.
  - O estado inicial vem do servidor: uma `Idempotency-Key` (`randomUUID()`) e o `totalEsperadoCentavos` em campos ocultos, e o CEP do cookie, que aparece como texto com o link "trocar".
  - O formulário é progressivo e funciona sem JS (o Next responde o POST com a página e o novo estado). Quando há erro, os campos voltam com os valores enviados (`defaultValue` do estado, com `key` para remontar).
  - Campos: e-mail, nome, CPF, telefone, logradouro, número, complemento, bairro, cidade, UF e método de pagamento (lista do contrato).
  - O lugar do Turnstile é um comentário e o campo `verificacaoHumana` ausente. Nenhum script novo, nem exceção na CSP.
- **`finalizarCompraAcao`** (`app/(checkout)/checkout/acoes.ts`):
  - Monta a entrada, valida com `checkoutEntradaSchema` (os erros vão por campo) e confere a chave com `chaveIdempotenciaSchema`.
  - Chama `finalizarCompra` e passa a resposta pela função pura `interpretarCheckout(status, corpo)`:

    | Resposta | O que a página faz |
    | --- | --- |
    | 201 ou 200 | `redirect('/pedido/<id>')` |
    | 409 `ja_finalizado` | `redirect('/pedido/<pedidoId>')` |
    | 409 `total_alterado` | volta com o novo total no campo oculto e o aviso "o valor mudou: confira e confirme" |
    | 409 `sem_saldo` | `redirect('/carrinho?erro=sem_saldo')` (aviso novo em `erros.ts`) |
    | 409 `carrinho_vazio` | `redirect('/carrinho')` |
    | 409 `em_andamento` | aviso "aguarde e envie de novo", com a mesma chave |
    | 429 | aviso de limite |
    | 422 | nova chave e aviso "confira os dados e envie de novo" |
    | 400 ou outro 409 | aviso genérico |
    | 5xx ou rede | aviso de falha, com a mesma chave (repetir é seguro) |

  - A loja vem do Host (`exigirLoja`) e o token, do cookie. Nada do formulário decide a loja ou o carrinho.
- **`/pedido/[id]`:**
  - Valida o id como UUID e chama `lerPedido` com o token do cookie. 404 vira `notFound()`.
  - Mostra o número, os itens (nome, variação, quantidade e preço), o subtotal, o frete, o total e "Aguardando pagamento". `metadata` com `robots: noindex`.
- **`/carrinho`:** "Finalizar compra" passa a ser um link para `/checkout`.
- **Estilos:** classes novas em `globais.css`, sem `style={...}`.

## 4. Testes
- **Contrato:** vetor fixo v3 (texto) e `verificacaoHumana` opcional.
- **API:**
  - Unitário: vetor fixo v3 em `vitrine.regras.spec.ts`; `configuracao.spec.ts` recusa `VERIFICADOR_HUMANO=falso` em produção e aceita com `PERMITIR_ADAPTADORES_FALSOS=sim`.
  - e2e (`checkout.e2e.spec.ts`):
    - chave fora da assinatura recusada: a assinatura feita sem a chave mas enviada com o cabeçalho dá 401, e o mesmo vale para a chave trocada depois de assinar;
    - repetição com outro `verificacaoHumana` devolve 200, e não 422;
    - verificador que recusa dá 400 e não cria pedido (verificador substituído no módulo de teste).
  - Ajustar o assinador de teste do e2e para v3.
- **Loja:**
  - `assinatura.spec.ts` com o vetor v3 e a chave no cabeçalho;
  - `checkout.spec.ts` para `interpretarCheckout`, cobrindo todas as linhas da tabela;
  - `csp.spec.ts` ou `proxy.spec.ts` para `cachePrivado` em `/checkout`, `/pedido/x` e `/carrinho`, e não em `/p/x`.
- **Fumaça com 2 réplicas** (`fumaca.spec.ts`):
  1. Adiciona ao carrinho, manda o CEP pelo formulário (303 para `/checkout` com o cookie `HttpOnly`), lê `/checkout` e preenche o formulário (CPF válido gerado a cada execução) sem JS.
  2. Recebe 303 para `/pedido/<uuid>`, e a página do pedido mostra "Aguardando pagamento" nas réplicas.
  3. `/checkout` e `/pedido` têm `private, no-store` e a CSP estrita: nonce, sem `unsafe-inline` e sem host de terceiros.
  - Observação: cada execução reserva uma unidade da calça da semente, sem expiração até a fatia 5.

## 5. Fecho
- `seguranca-revisor` sobre a fatia. Corrigir os achados médios ou acima e registrar os baixos na 0006.
- Decisão 0006: seção "Fatia 3b" (assinatura v3, verificador falso, CEP em cookie, layout próprio, `no-store`). Tirar das pendências a chave fora da assinatura.
- Plano da etapa 4: registrar o que foi feito na 3b. `apps/loja/CLAUDE.md`: os route groups e o checkout.
- Verificação:
  - `pnpm turbo run lint typecheck test build --filter=...[origin/main]` e `pnpm format:check`;
  - `pnpm --filter @ecommerce/api test:e2e` (Docker e `REDIS_URL`);
  - as fumaças com réplicas (API e loja).
- Commit "Checkout (4b, fatia 3b): página de checkout na loja" em `gleidson`, sem push.
