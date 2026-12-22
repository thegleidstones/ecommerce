# 0005: Vitrine e carrinho (Etapa 4a)

Data: 16/12/2026. Situação: **Decidido**, com os riscos aceitos e as pendências listados no fim.

Resolução Host → loja, rotas públicas de leitura do catálogo, tema fase 1, `packages/ui`, `apps/loja` (Next.js com SSR) e carrinho. Plano e histórico das fatias: `docs/planos/etapa-4-loja-checkout.md` (seção 4a). Fontes: seções 6, 8.9 e 13 da arquitetura e as decisões 0002 a 0004. Cada fatia passou pelo `seguranca-revisor`, e o conjunto passou por uma revisão transversal no fecho (abaixo).

## Decisões

| Tema | Decisão | Motivo |
|---|---|---|
| Resolução Host → loja | `resolver_loja_por_host` (SECURITY DEFINER, dono `resolvedor_acesso`) devolve só `id` e `status`. Por ora cobre subdomínio de `DOMINIO_LOJAS`; a tabela `dominios` entra depois. `subdominioDoHost` fica no contrato e vale para API e loja. Nomes reservados (`SUBDOMINIOS_RESERVADOS`) recusados na criação e na resolução. | O `app` não lê `tenants`; uma regra única de Host nos dois lados. |
| Cache da resolução | Namespace global novo `host` em `chaveRedisGlobal` (a lista fechada da 0003 passa a ser `auth`, `limite` e `host`): 5 min para loja encontrada, 30 s para ausente. Ativar loja pelo Master limpa o cache. | Exceção aprovada à regra "toda chave carrega a loja": a chave existe justamente para descobrir a loja. O cache negativo freia varredura de subdomínios. |
| Loja indisponível | Loja inexistente, `pendente` ou `suspensa`: o mesmo 404 na API e a mesma página 404 na loja. | Não revela se a loja existe nem o motivo. |
| Confiança loja → API | A loja é um BFF: só o servidor dela chama a API. As rotas `/vitrine/*` exigem assinatura HMAC-SHA256 (`CHAVE_VITRINE`, só na API e na loja), **obrigatória** (sem ela, 401). Formato `vitrine-v2`: momento (60 s), método, caminho com a query codificada como enviada, Host, IP do cliente, SHA-256 dos bytes exatos do corpo (`rawBody`) e token do carrinho. A `vitrine-v3` (4b, fatia 3b; decisão 0006) acrescenta a `Idempotency-Key`. Um vetor fixo é testado nos dois lados. | Protege os limites por IP e o Host sem expor a API a cada domínio de loja. |
| Abuso da assinatura | Assinatura inválida conta pelo IP da conexão: 429 depois de 30 em 15 min, só a primeira da janela vai para o log. Assinatura de escrita vale uma vez (`SET NX` por 2 min em `tenant:{id}:vitrine-assinatura:*`). | Sem log inundado; chamada copiada da rede interna não se repete. |
| Produção sem chave | `DOMINIO_LOJAS` e `CHAVE_VITRINE` obrigatórias em produção; sem elas `/vitrine` responde 503. A loja recusa a chave de exemplo em produção. | Falha fechada. |
| Guards | `GuardVitrine` (loja pelo Host, ator `visitante`). O `GuardOrigem` só deixa passar sem Origin as rotas com `METADADO_VITRINE` **e** caminho `/vitrine/`; elas exigem a assinatura, que um navegador não produz. | As escritas do painel sem Origin continuam recusadas. |
| Contratos da vitrine | `packages/contratos/vitrine` com `.pick`. Disponibilidade só como booleano (`disponivel`, `emEstoque`), nunca o saldo. Custo nunca sai (teste). | Estoque exato não vai para a concorrência; campo novo do painel não vaza. |
| Leitura do catálogo | `GET /vitrine/produtos` (filtro `categoria` com subcategorias, `ordem`, até 48 por página e 500 páginas), `GET /vitrine/produtos/:slug` e `GET /vitrine/categorias`. Busca textual fica para o Typesense. Produto sem variação ativa some. | Paginação limitada; Postgres basta na Fase 1. |
| Slug antigo | A API responde `{ tipo: 'redirecionamento', slug }` e a loja devolve **308** (`permanentRedirect`). | Um 301 da API seria seguido pelo fetch da loja numa chamada sem assinatura. |
| Limite de leitura | A API não limita leitura por IP. | O cache absorve o tráfego e um limite por IP prejudicaria robôs de busca. O limite vai para a borda (pendência). |
| Tema fase 1 | `temaSchema` estrito (`esquema: 1`): 4 cores com contraste mínimo (4,5:1 texto/fundo e texto/primária, 3:1 primária/fundo), fontes de lista fechada, raio em enum, logo por id de imagem, 3 modelos de cabeçalho e rodapé, até 5 banners com link interno estruturado. **Nenhum CSS, HTML ou JS livre**: `cssDoTema` revalida e gera só `:root { --loja-* }`. | O lojista personaliza sem injetar código na loja (e no checkout). |
| Tabelas do tema | `temas_loja` (rascunho, revisão, publicado, versão), `temas_loja_versoes` (histórico imutável, sem quem publicou) e `imagens_loja` (exclusão lógica), com RLS forçado e sem acesso da `plataforma`. A `revisao` evita sobrescrever a edição de outra pessoa (409). Publicar grava a versão, o evento `tema.publicado` no outbox e a auditoria. | Nenhum dado pessoal em tabela imutável; quem publicou fica na auditoria. |
| Permissão | `aparencia.editar` (dono e gerente). | O tema muda a loja inteira. |
| Tema na leitura | `GET /vitrine/loja` traz o tema publicado ou o padrão (`versao: 0`). O JSON é validado de novo ao ler; formato inválido cai no padrão com aviso. Imagem que deixou de estar pronta some. | Um dado antigo ou corrompido nunca quebra a loja. |
| Contato na leitura | `GET /vitrine/loja` traz também `emailContato` (e-mail público ou `null`; etapa 6, fatia 2b, decisão 0010). O evento `loja.contato_alterado` apaga o cache da vitrine. O formato não é conferido de novo ao ler. | Um valor estranho não derruba o site. |
| `apps/loja` | Next.js 16 com SSR, `output: 'standalone'`, porta 3002, mobile-first, componentes de `@ecommerce/ui`. Rotas `/`, `/c/[slug]`, `/p/[slug]` e `/carrinho`. Imagens com `srcset` das versões prontas, sem o otimizador do Next. | Uma aplicação sem estado, que escala por réplica. |
| CSP | `proxy.ts` gera nonce e CSP a cada resposta: `script-src 'self' 'nonce-…' 'strict-dynamic'`, `style-src` com nonce, `img-src` só da origem das imagens, `frame-ancestors 'none'`, sem `unsafe-inline` (`unsafe-eval` só em dev). Sobrescreve `x-nonce` do cliente, inclusive em prefetch. HSTS em produção; sem `upgrade-insecure-requests`. | Nenhum script de terceiros; Pixel e GA4 entram depois, com consentimento. |
| Cache | O HTML não fica em cache (o nonce muda a cada resposta). Cache próprio de dados no Redis: `host:vitrine:<host>` → id (60 s) e o hash `tenant:<id>:vitrine`, com um campo por SHA-256 de Host e caminho (60 s por campo com `HEXPIRE`, teto de 1 h na chave, nada acima de 512 KB). Leituras em cache vão com IP `0.0.0.0`. O que sai do cache passa de novo pelo schema e precisa conferir com o Host. 404 não entra. Redis fora do ar = sem cache. A CDN guarda só `/_next/static` e imagens. | O cache em disco do Next quebraria com 2 réplicas, e o `cacheHandler` do Next seria difícil de auditar. A 4b invalida apagando a chave da loja, sem chamar a loja. |
| Saúde e encerramento | Loja com `/saude/vivo` e `/saude/pronto` (fora do `proxy.ts`). O pronto não depende da API nem do Redis. SIGTERM termina as requisições em andamento; o Caddy tenta outra réplica por 5 s. | Uma réplica da loja não sai do ar porque a API caiu. |
| Carrinho | No Redis da API: `tenant:{id}:carrinho:{sha256 do token}`, HASH por variação, escrito por script Lua (50 linhas, 20 unidades, validade no mesmo passo). Guarda só variação, quantidade e o preço visto (só para o aviso `preco_alterado`); preço, nome e disponibilidade são relidos do banco a cada leitura. Carrinho novo vale 24 h; a primeira leitura pela página estende para 7 dias, renovados a cada uso. Sem reserva de estoque. | Efêmero, seguro com réplicas, e um dump do Redis não entrega tokens usáveis. |
| Rotas do carrinho | `GET /vitrine/carrinho`, `POST /vitrine/carrinho/itens`, `PATCH` e `DELETE /vitrine/carrinho/itens/:variacaoId`, todas com o carrinho inteiro e `no-store`. Esgotado: 409. Inexistente, inativo ou de outra loja: o mesmo 404. | Uma resposta só; não distingue produto de outra loja. |
| Limites do carrinho | 60 escritas por carrinho, 120 por IP **na loja** e 20 carrinhos novos por IP na loja. Sem IP do cliente, só o teto por carrinho, com aviso. A leitura não conta. | CGNAT não soma lojas; um balde único travaria a loja inteira. |
| Cookie e escrita | Token de 32 bytes em `__Host-carrinho` (`HttpOnly; Secure; SameSite=Lax; Path=/`, 7 dias; `carrinho` sem `Secure` em dev), criado na primeira adição. Escrita só por Server Actions, que funcionam sem JavaScript e releem o produto no servidor. Erros por `?erro=` de lista fechada. O `proxy.ts` recusa POST sem Origin. | CSRF coberto pela checagem Origin × Host do Next, reforçada na loja. |
| Host e IP na loja | IP do cliente pelo `X-Forwarded-For` contado da direita (`SALTOS_PROXY`: 0 em dev, 1 atrás do Caddy, obrigatório em produção). `X-Forwarded-Host` só quando o Host não é de loja (fetch interno do Next depois do `redirect` de uma action), pela regra de `src/lib/host.ts`. | O cliente não escolhe o próprio IP nem a loja. |
| Logs | `x-vitrine-assinatura`, `x-vitrine-ip` e `x-vitrine-carrinho` no `redact`. | Token e assinatura não vão para o log. |

## Exceções registradas às regras do CLAUDE.md

- **Chave de Redis sem a loja:** namespace `host` (índice Host → loja, na API e na loja). Guarda só o id da loja.
- **SQL cru:** `tx.execute` parametrizado, com filtro explícito de loja além do RLS, na listagem da vitrine (fatia 2) e na consulta das variações do carrinho (fatia 5). Aprovado: o Drizzle não expressa bem o "a partir de" por produto e a releitura em lote do carrinho.

## Riscos aceitos

- Com PATCH de 1 a 20 dá para descobrir o saldo exato até 20 unidades (aviso `indisponivel`). A mesma informação aparece no checkout; os limites por carrinho e por IP freiam a varredura.
- A vitrine não limita leitura por IP: o limite fica na borda.
- `API_URL_INTERNA` em `http` pressupõe rede interna privada entre loja e API. Em nuvem, rede privada obrigatória (ou exigir `https`).
- O `next/font/google` baixa as fontes no build; uma falha de rede derruba o build.
- ~~`import 'server-only'` ainda não está nos módulos com a chave~~: resolvido no fecho da 4b (decisão 0006).

## Requisitos de produção

- **Borda:** sobrescrever `X-Forwarded-Host` e `X-Forwarded-For`; a loja e a API nunca alcançáveis sem o proxy. Com Cloudflare na frente do Caddy, `trusted_proxies` com as faixas da Cloudflare e `SALTOS_PROXY` igual ao número de saltos. Limite de leitura por IP na Cloudflare. 404 na borda para `/saude/*` vindo de fora.
- **Redis:** 7.4 ou mais novo (`HEXPIRE`). Cache da vitrine e carrinho numa instância separada das filas e sessões, com `maxmemory` (`allkeys-lru` só no cache) e alerta. Usuário ACL próprio para a loja, só com `~host:vitrine:*` e `~tenant:*:vitrine` e os comandos usados.
- **Contêiner da loja:** `read_only`, `cap_drop: [ALL]`, `no-new-privileges` e imagem base fixada por digest.

## Pendências

- **4b:** consumidor de `tema.publicado` e dos eventos do catálogo apaga `tenant:<id>:vitrine`. ~~Suspender a loja apaga o cache~~: feito na etapa 7, fatia 2 (decisão 0011). Trocar ou liberar subdomínio apagam `host:*` dos endereços envolvidos (`ResolucaoLojaService.invalidar` e `host:vitrine:<host>`) e `tenant:<id>:vitrine`. Checkout reaproveita o `rawBody` no webhook e o carrinho.
- **4c:** envio e processamento de `imagens_loja`, histórico e "voltar à anterior" do tema, tela Aparência.
- Tabela `dominios` (domínio próprio) na resolução.
- `next/font/local` com os arquivos no repositório, para o CI.
- ~~`server-only` instalado e importado nos módulos com a chave~~: feito no fecho da 4b (decisão 0006).
- Contador de itens no cabeçalho (exigiria uma chamada à API por página).

## Revisão de segurança do fecho (16/12/2026)

Revisão transversal das 5 fatias pelo `seguranca-revisor`: nada crítico nem alto. A cadeia loja → API (texto assinado sem ambiguidade, anti-repetição cobrindo a janela inteira, `GuardOrigem` com metadado e prefixo), as chaves do carrinho, o RLS forçado nas tabelas novas, a revalidação do cache e do tema e o `redact` foram conferidos.

**Corrigido:**
- **`/vitrine` no endereço público da API (médio).** A assinatura era a única barreira: com a `CHAVE_VITRINE` vazada da loja, qualquer pessoa na internet escolheria Host e IP. Agora o Caddy responde 404 para `/vitrine` e `/vitrine/*` em `api.`, e a loja usa só a rede interna (`API_URL_INTERNA`). A fumaça da API confere. Em produção, a mesma regra na Cloudflare.
- **Chaves com funções trocadas.** Em produção, a API recusa `CHAVE_SEGREDOS`, `CHAVE_HMAC` e `CHAVE_VITRINE` iguais entre si (a da vitrine também fica na loja, exposta à internet).
- **Formato divergente da `CHAVE_VITRINE`.** Um formato único no contrato (`FORMATO_CHAVE_VITRINE`, 32 bytes em base64) na API e na loja.
- **Origem de loja no CORS.** A porta 3002 saiu de `CORS_ORIGINS` (`.env.example` e compose), e em produção a API recusa origem no `DOMINIO_LOJAS`: ela ganharia credenciais e passaria no `GuardOrigem` do painel (o risco da 0003).
- **Imagens sem origem na CSP.** `IMAGENS_URL_PUBLICA` passou a ser obrigatória em produção também na loja.

**Registrado (sem correção agora):**
- **`X-Forwarded-Host` (4c).** Hoje só um Host interno chega à loja sem ser de loja, e o efeito é nulo. Com domínio próprio, a resolução por `dominios` usa **só o Host**, e o `X-Forwarded-Host` passa a valer apenas quando o Host for o endereço interno da própria réplica.
- **Varredura de subdomínios.** A loja não guarda o 404, e a API guarda a ausência por 30 s por subdomínio: com DNS curinga, cada subdomínio aleatório vira uma consulta ao banco. Requisito da borda: taxa por IP para Host desconhecido. Opcional: a loja guardar a ausência por 30 s.
- **Chaves com a loja fora de `tenant:`.** `limite:vitrine-carrinho-<loja>:*` e `limite:vitrine-carrinho-novo-<loja>:*` (15 min, HMAC do IP) e os dois subprefixos do namespace `host`: `host:sub:*` (API, por `chaveRedisGlobal`) e `host:vitrine:*` (loja, que não confere a lista fechada). Uma limpeza por `tenant:<id>:*` não alcança as de limite; elas expiram sozinhas.
- **Worker com a `CHAVE_VITRINE`.** O worker herda a variável do ambiente comum da API sem usá-la. Separar quando a configuração do worker deixar de exigir as variáveis da API.
- **Deploy gradual da loja.** Réplicas de builds diferentes não casam as Server Actions: definir `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` por ambiente e um `deploymentId` no `next.config.ts` antes do deploy com troca gradual.
- **Borda:** remover `x-nonce` e `x-middleware-subrequest` das requisições de fora (defesa em profundidade; o `proxy.ts` já sobrescreve o `x-nonce`).
- **Bloqueante para produção:** o usuário ACL próprio da loja no Redis. Hoje uma execução remota de código na loja alcança `auth:*` (sessões do painel e do Master).
