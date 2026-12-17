# apps/loja: vitrine (Next.js, SSR)

Plano: `docs/planos/etapa-4-loja-checkout.md` (4a, fatias 4 e 5; 4b, fatia 3b). Decisões: `docs/decisoes/0005-vitrine-carrinho.md` e `0006-checkout-pedidos.md`.

- **Route groups:** `app/layout.tsx` só tem o documento e as variáveis do tema; `app/(vitrine)/` tem cabeçalho, rodapé e as páginas do catálogo e do carrinho; `app/(checkout)/` (`/checkout` e `/pedido/[id]`) tem layout mínimo, sem seção, banner ou script do tema.
- **Só o servidor fala com a API** (BFF), pela rede interna (`API_URL_INTERNA`; `/vitrine` não existe no endereço público da API). As rotas `/vitrine/*` exigem assinatura HMAC (`CHAVE_VITRINE`): use sempre `src/lib/api-vitrine.ts`, que assina o caminho exatamente como ele é enviado. A chave nunca vai para um componente de cliente.
- **A loja vem do Host**, conferido com `subdominioDoHost` do contrato. Nunca de um id na URL ou no corpo.
- **CSP estrita com nonce** (`src/proxy.ts`): nada de script de terceiros, `<script>` inline sem nonce, `style={...}` ou `unsafe-inline`. Pixel e GA4 entram depois, com consentimento.
- **Nada de CSS, HTML ou JS do lojista.** O tema chega como dados validados e vira variáveis com `cssDoTema`.
- **O cache fica nos dados, nunca no HTML** (o HTML leva o nonce). Cache no Redis por `src/lib/cache-vitrine.ts`: o dado de loja fica em `tenant:{id}:vitrine`, e o índice `host:vitrine:{host}` guarda só o id. Nada de cache em memória ou disco da réplica (`unstable_cache`, `'use cache'`). Nada do visitante entra numa leitura em cache, e o que sai do cache passa de novo pelo schema.
- Saúde em `/saude/vivo` e `/saude/pronto` (fora do `proxy.ts`). Fumaça com réplicas: `LOJA_URL_EXTERNA=http://lojas.localhost:8080 pnpm --filter @ecommerce/loja test`.
- Carrinho, checkout e pedido: `Cache-Control: private, no-store` (`cachePrivado` em `src/lib/csp.ts`). O carrinho fica no Redis da API; a loja guarda só o token no cookie `__Host-carrinho` (`carrinho` em dev), via `src/lib/carrinho.ts`, e escreve só em Server Actions (`src/app/(vitrine)/carrinho/acoes.ts`, `src/app/(checkout)/checkout/acoes.ts`), que funcionam sem JS. O checkout manda a `Idempotency-Key` assinada (v3), gerada no servidor; o CEP fica no cookie `__Host-checkout-cep`, nunca na URL; as respostas da API passam por `interpretarCheckout` (`src/lib/checkout.ts`).
- Escritas na API levam o IP real do cliente (`SALTOS_PROXY`, `src/lib/ip-cliente.ts`), o corpo exato e o token na assinatura. O Host sai de `src/lib/host.ts` (cobre o fetch interno do Next depois do `redirect` de uma action).
- Mobile-first, componentes de `@ecommerce/ui`, imagens com `srcset` das versões prontas (sem otimizador do Next).
- Next 16: o middleware se chama `proxy.ts`. Leia `node_modules/next/dist/docs` antes de usar uma API do Next.
- Dev: `pnpm --filter @ecommerce/loja dev` → `http://aurora.lojas.localhost:3002` (a API precisa de `CHAVE_VITRINE` e `DOMINIO_LOJAS` iguais às da loja).
