# apps/loja: vitrine (Next.js, SSR)

Plano: `docs/planos/etapa-4-loja-checkout.md` (4a, fatias 4 e 5). Decisão: `0005` (a escrever no fecho da 4a).

- **Só o servidor fala com a API** (BFF). As rotas `/vitrine/*` exigem assinatura HMAC (`CHAVE_VITRINE`): use sempre `src/lib/api-vitrine.ts`, que assina o caminho exatamente como ele é enviado. A chave nunca vai para um componente de cliente.
- **A loja vem do Host**, conferido com `subdominioDoHost` do contrato. Nunca de um id na URL ou no corpo.
- **CSP estrita com nonce** (`src/proxy.ts`): nada de script de terceiros, `<script>` inline sem nonce, `style={...}` ou `unsafe-inline`. Pixel e GA4 entram depois, com consentimento.
- **Nada de CSS, HTML ou JS do lojista.** O tema chega como dados validados e vira variáveis com `cssDoTema`.
- **O cache fica nos dados, nunca no HTML** (o HTML leva o nonce). As chaves levam o Host e as tags levam a loja (`loja:{tenantId}`). Nada do visitante entra numa leitura em cache.
- Carrinho e checkout: `Cache-Control: private, no-store`.
- Mobile-first, componentes de `@ecommerce/ui`, imagens com `srcset` das versões prontas (sem otimizador do Next).
- Next 16: o middleware se chama `proxy.ts`. Leia `node_modules/next/dist/docs` antes de usar uma API do Next.
- Dev: `pnpm --filter @ecommerce/loja dev` → `http://aurora.lojas.localhost:3002` (a API precisa de `CHAVE_VITRINE` e `DOMINIO_LOJAS` iguais às da loja).
