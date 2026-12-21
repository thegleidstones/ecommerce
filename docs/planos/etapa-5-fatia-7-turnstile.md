# Etapa 5, fatia 7: Turnstile no checkout

Data: 21/12/2026. Situação: **feita em 21/12/2026** (falta só o widget real, em produção).

## Contexto
A decisão 0006 diz que o checkout não abre ao público sem desafio anti-robô: hoje um robô que troca de IP, carrinho e CPF prende o estoque de uma loja. Decidido com o usuário em 21/12/2026: com a Cloudflare fora do ar, o checkout **recusa** e pede nova tentativa; depois desta fatia vem o **frete (Melhor Envio)**.

## Ajustes ao plano original
1. **Chaves do Turnstile só na API.** API e worker leem a mesma configuração, mas o worker não verifica ninguém. A exigência de `TURNSTILE_CHAVE_SITE`, `TURNSTILE_CHAVE_SECRETA` e `DOMINIO_LOJAS` vai para `validarConfiguracaoDoServico(config, 'api')`, não para o schema geral; no compose, a chave secreta entra em `ambiente-so-api`.
2. **Chaves de teste em produção:** recusadas, salvo com `PERMITIR_ADAPTADORES_FALSOS=sim` (compose local de réplicas), a mesma regra dos outros falsos.
3. **`verificar(token)` perde o parâmetro `ip`:** foi decidido não enviá-lo à Cloudflare, então ninguém o usaria. O e2e que confere os argumentos muda junto.
4. **O token fica em `DesafioHumano`, não no formulário.** A `key={estado.versao}` remonta só o `<form>`: um token guardado em `FormularioCompra` sobreviveria à resposta e seria reenviado já gasto. O componente guarda o token no próprio campo oculto e avisa o formulário só com um booleano, que volta a `false` ao desmontar.
5. **Nonce do `api.js`:** lido do DOM (`document.querySelector('script[nonce]')?.nonce`), porque uma Server Action traz props com o nonce de outra requisição, diferente do nonce do documento aberto.
6. **Roteiro:** `docs/planos/etapa-5-pagamentos-frete-fiscal.md` já existe com o histórico. O roteiro entra como seção nova e a linha de situação é atualizada; nada é sobrescrito.
7. **Ordem de ativação** (documentar): publicar API e loja novas com `falso`, e só então ligar `turnstile`. Loja antiga com ele ligado recusaria todo checkout.

## Plano

Documentação conferida: o token vale 5 min e uma vez; `api.js` funciona com nonce e `strict-dynamic`; um hostname cobre os subdomínios (um widget para `DOMINIO_LOJAS`).

### 1. Contrato (`packages/contratos/src/vitrine/vitrine.ts`)
- `pagamentoVitrineRespostaSchema` ganha `verificacao: { provedor: 'turnstile', chaveSite } | null`, com padrão `null` (compatível no deploy). A API é a única fonte da chave pública, e a loja não ganha variável.
- `verificacaoHumana` continua opcional em `checkoutEntradaSchema`: quem exige é o adaptador.

### 2. API
- `config/configuracao.ts`: `VERIFICADOR_HUMANO` = `falso` ou `turnstile`; `TURNSTILE_CHAVE_SITE` e `TURNSTILE_CHAVE_SECRETA`, obrigatórias com `turnstile`; `TURNSTILE_URL` (só https em produção) e `TURNSTILE_TIMEOUT_MS` (3000). Produção recusa as chaves de teste da Cloudflare.
- `modules/verificacao-humana/verificador-humano-turnstile.ts` (novo), no padrão do `ClienteAsaas` (timeout, `redirect: 'error'`, Zod, erro sem `cause`):
  - token ausente: `false`, sem chamar a Cloudflare;
  - `success: false` por token inválido, vencido ou repetido: `false` (o 400 `verificacao_humana` atual);
  - sucesso: conferir `action = checkout` e `hostname` dentro de `DOMINIO_LOJAS` (dispensado só com chave de teste);
  - timeout, rede, 5xx, resposta inválida ou chave secreta recusada: **503** `verificacao_indisponivel`. A loja já mostra "Tente de novo em instantes" e mantém a chave.
  - **Não envia o IP do comprador** (`remoteip` é opcional): menos dado a terceiro.
- `verificacao-humana.module.ts`: novo caso no `switch`. `CheckoutService.pagamento()` devolve `verificacao`. A ordem do checkout não muda.
- `infra/logs/logger.ts`: `TURNSTILE_CHAVE_SECRETA` no `redact`, com teste.

### 3. Loja (`apps/loja`)
- `lib/csp.ts` e `proxy.ts`: `frame-src https://challenges.cloudflare.com` **só em `/checkout`**. `script-src` não muda (`strict-dynamic` cobre).
- `(vitrine)/carrinho/page.tsx:109`: trocar `<Link>` por `<a>` em "Finalizar compra". Na navegação interna do Next vale a CSP do carrinho, que bloquearia o iframe.
- `(checkout)/checkout/desafio-humano.tsx` (novo, cliente): carrega `api.js?render=explicit`, renderiza com `action: 'checkout'`, renova ao vencer e remove ao desmontar. O formulário já remonta por `estado.versao`, então cada resposta gera token novo.
- `formulario-compra.tsx`: widget no lugar reservado, botão liberado só com token, mensagem de erro e `<noscript>`.
- `acoes.ts`: envia o token em `verificacaoHumana`. `api-vitrine.ts`: `lerMetodosPagamento` passa a devolver também `verificacao`.
- **Mudança de comportamento:** com o Turnstile ligado, finalizar a compra exige JavaScript. Com o falso, segue sem JS.

### 4. Ambiente e documentação
- `apps/api/.env.example` e `infra/docker-compose.apps.yml`: variáveis novas; o padrão local continua `falso`.
- `docs/integracoes/turnstile.md` (criar o widget, chaves de teste, trocar a chave) e plano em `docs/planos/etapa-5-fatia-7-turnstile.md`.
- Decisão 0006: exceção à regra "terceiros em fila" (a conferência é síncrona), recusa na queda, CSP, IP não enviado, JS obrigatório. Atualizar o plano geral (próxima: frete) e o `apps/loja/CLAUDE.md`.
- Pendências a registrar: domínio próprio do lojista (plano gratuito: 10 hostnames por widget, 20 widgets) e aviso de privacidade com o jurídico.

**Fora do escopo:** Turnstile em login ou cadastro, teto de reservas por loja, liberação dos falsos por adaptador (perde o sentido com o frete real).

### Ordem de execução
1. Salvar este plano em `docs/planos/`; skill `docker-subir-etapa` (Redis e Testcontainers; Postgres para o navegador).
2. Contrato → API com testes → loja com testes → documentação.
3. Verificação → agente `seguranca-revisor` → correções → commit "Pagamentos (5, fatia 7): Turnstile no checkout" → skill `docker-parar-tudo`.

### Verificação
- **Unitários:** adaptador (sucesso, ausente, repetido, `action` ou hostname errado, timeout, 5xx, chave recusada, segredo e token fora de log e erro); configuração; CSP com `frame-src` só no checkout; `interpretarCheckout` com 503.
- **e2e da API** (`test/vitrine/checkout.e2e.spec.ts`), com servidor falso em `test/apoio/turnstile-falso.ts`: válido cria o pedido; ausente ou recusado dá 400 e nada é criado; queda dá 503, sem pedido nem reserva; a repetição da mesma chave não chama a Cloudflare; `verificacao` aparece em `GET /vitrine/pagamento`.
- `pnpm turbo run lint typecheck test build` filtrado em contratos, api e loja; `pnpm format:check`; fumaça da loja.
- **Navegador**, com as chaves de teste da Cloudflare: carrinho → checkout → pedido na Aurora, inclusive a 375 px; chave que sempre bloqueia; erro no formulário gera token novo; console sem violação de CSP.
- **Não verificável agora:** widget real no domínio de produção.
