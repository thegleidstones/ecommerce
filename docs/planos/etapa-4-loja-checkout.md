# Plano da Etapa 4: loja, carrinho, checkout, pedidos e outbox

Data: 16/12/2026. Situação: **4a e 4b feitas** (17/12/2026); **4c feita** (fatias 1, pedidos, 2, imagens da loja, 3, histórico do tema, 4a, tela Aparência, e 4b, histórico na tela, feitas em 17/12/2026). Etapa 4 concluída; próxima: **etapa 5** (pagamentos, frete e fiscal, ARQUITETURA), em `docs/planos/etapa-5-pagamentos-frete-fiscal.md`. As decisões vão para `docs/decisoes/0005-*.md` (4a), `0006-*.md` (4b) e `0007-*.md` (4c).

Base: CLAUDE.md, ARQUITETURA seções 6 (Loja), 7 (domínios), 8.2 (regras de pagamento), 8.9 (personalização, fase 1), 9 (outbox e estoque), 13 (Fase 1), decisões 0002 e 0004.

## Divisão

O escopo é grande demais para uma sessão. Fica dividido assim, com cada etapa em fatias commitáveis como no catálogo:

- **4a, vitrine e carrinho:** resolução Host → loja, rotas públicas de leitura, `apps/loja`, `packages/ui`, tema fase 1 e carrinho.
- **4b, checkout, pedidos, estoque e outbox:** publicador do outbox, pedidos, reserva com validade, adaptador de pagamento falso, webhook, expiração e invalidação de cache.

- **4c, telas do painel:** Aparência (rascunho, pré-visualização e publicação do tema) e Pedidos (lista e detalhe, só leitura).

A 4a não depende da 4b. A 4b usa o carrinho e as rotas públicas da 4a.

## Já existe (reaproveitar)

- `EstoqueService.reservar` (UPDATE condicional) e os tipos de movimentação `reserva`, `liberacao` e `baixa` no banco, mas ainda sem `liberar` nem `baixar`.
- `gravarEventoOutbox` e a tabela `outbox_eventos` com chave única por loja. O publicador ainda não existe (pendência da 0002). O papel `sistema` já foi criado.
- `executarJobDaLoja`, `chaveRedisDaLoja`, `limites.service` e o padrão de fila do catálogo (id de job determinístico).
- Schemas da loja derivados com `.pick` (decisão 0004).
- `tenants.subdominio`. Ainda não existe a tabela `dominios` (o domínio próprio vem depois, mas a resolução já considera essa tabela).

---

## 4a: vitrine e carrinho

### Fatia 1: resolução Host → loja (API)
- Função `resolver_loja_por_host(host)` com SECURITY DEFINER, de dono `resolvedor_acesso`. Devolve só `id` e `status`. Por ora cobre subdomínio; depois também `dominios`.
- Nomes reservados (`www`, `api`, `painel`, `master`, `admin`, `mail`, `status`, `docs`) recusados na criação da loja e na resolução.
- Cache no Redis host → loja com TTL curto (5 min) e cache negativo curto (30 s, contra varredura). Exige o namespace global novo `host`, que precisa de revisão (lista fechada da 0003).
- Loja `pendente` ou `suspensa`: página própria e 404 genérico na API, sem revelar o motivo.
- **Confiança loja → API:** a vitrine chama a API pelo servidor (BFF). As rotas `/vitrine/*` recebem o host da loja e o IP real do cliente em cabeçalhos assinados por HMAC (`CHAVE_VITRINE`, só nas duas aplicações). Isso protege os limites de tentativa sem expor a API para cada domínio de loja.
- **Feito (16/12/2026):** a assinatura ficou **obrigatória** (sem ela, 401), mais simples e mais estrita que aceitar chamadas sem assinatura. Ela cobre momento (validade de 60 s), método, caminho com query, Host e IP; o corpo ainda não entra e deve entrar na fatia 5, que tem escrita. `DOMINIO_LOJAS` e `CHAVE_VITRINE` são obrigatórias em produção; sem elas, `/vitrine` responde 503. Ativar uma loja pelo Master limpa o cache. Ainda não existe rota de suspensão: quando ela vier, precisa chamar `ResolucaoLojaService.invalidar`. Rota de teste: `GET /vitrine/loja`.
- **Resolvido na fatia 5:** o corpo entrou na assinatura (v2), e o `GuardOrigem` deixa passar as rotas marcadas como vitrine, que exigem a assinatura.

### Fatia 2: rotas públicas de leitura (contrato → API)
- `packages/contratos/vitrine`: loja (nome, tema publicado), lista e detalhe de produto, categorias. Tudo com `.pick`.
- A disponibilidade sai como `disponivel: boolean` por variação, nunca como saldo exato (não entrega estoque à concorrência).
- Slug antigo → 301 por `slug_redirecionamentos`.
- Guard próprio `GuardVitrine` (contexto da loja pelo host, ator `visitante`), limite por IP e respostas com `Cache-Control` adequado.
- Busca textual fica fora (Typesense em etapa própria). A listagem usa o Postgres, paginada.
- Testes: isolamento (host da Aurora nunca devolve produto da Brisa), produto rascunho e arquivado invisíveis, custo ausente.
- **Feito (16/12/2026):** foram criadas `GET /vitrine/produtos` (filtros `categoria`, com subcategorias, e `ordem`: `recentes`, `menor_preco` ou `maior_preco`; até 48 por página e 500 páginas), `GET /vitrine/produtos/:slug` e `GET /vitrine/categorias`.
  - A listagem mostra o preço "a partir de", o preço cheio só quando a variação mais barata está em promoção, `emEstoque` e a primeira imagem pronta.
  - Produto sem variação ativa some da listagem e do detalhe.
  - Slug antigo responde `{ tipo: 'redirecionamento', slug }`, e a loja devolve o 301. O 301 do HTTP não foi usado porque o fetch da loja o seguiria sozinho e a nova chamada iria sem assinatura.
  - O detalhe reaproveita `ProdutosService.buscarAtivoPorSlug`.
  - **Limite:** não há limite por IP nas leituras, porque o cache da loja e da CDN absorve o tráfego e um limite por IP prejudicaria robôs de busca. O que tem limite são as chamadas com assinatura inválida: contam pelo IP da conexão, respondem 429 depois de 30 em 15 min e só a primeira da janela vai para o log.
  - **Para a fatia 4:** a loja deve assinar o caminho exatamente como vai enviá-lo, com a query já codificada (`%20`, não espaço).

### Fatia 3: tema fase 1 (contrato, banco e API)
- Tabela `temas_loja` (skill `nova-tabela-multitenant`): `rascunho` e `publicado` em jsonb validados por Zod, `versao` e `publicado_em`. Histórico simples numa tabela `temas_loja_versoes`.
- Schema do tema: cores em hex (com checagem de contraste mínimo do texto sobre o fundo), fonte de uma lista fechada, raio de borda em enum, logo (id de imagem já processada), modelo de cabeçalho e rodapé (3 opções), banners (imagem, texto e link interno).
- **Nenhum CSS, HTML ou JS livre.** O tema vira variáveis CSS geradas no servidor a partir de valores já validados.
- Rotas do painel (`/painel/tema`: ler, salvar rascunho, publicar) e a rota pública que devolve só o `publicado`.
- A tela "Aparência" no painel fica para a 4c. Na 4a, o tema vem da semente e da API.
- **Feito (16/12/2026):**
  - Contrato `packages/contratos/src/tema`: `temaSchema` estrito (`esquema: 1`, 4 cores com contraste mínimo de 4,5:1 para texto/fundo e texto/primária, fontes de títulos e texto de uma lista fechada, raio `reto|suave|arredondado`, `logoImagemId`, cabeçalho e rodapé com 3 modelos cada, até 5 banners com link interno estruturado `inicio|categoria|produto`, nunca URL livre). `cssDoTema` revalida e gera só `:root { --loja-* }` (nomes estáveis em `VARIAVEIS_TEMA`).
  - Migrações 0011 (tabelas) e 0012 (RLS e grants): `temas_loja` (uma linha por loja: `rascunho`, `revisao`, `publicado`, `versao`, `revisao_publicada`, `publicado_em`), `temas_loja_versoes` (histórico imutável) e `imagens_loja` (exclusão lógica). Plataforma sem acesso.
  - Rotas `GET /painel/tema` (`loja.ler`), `PUT /painel/tema/rascunho` e `POST /painel/tema/publicar` (permissão nova `aparencia.editar`, só dono e gerente). A `revisao` evita sobrescrever a edição de outra pessoa (409). Publicar de novo a mesma revisão não cria versão. A publicação grava a versão, o evento `tema.publicado` no outbox e a auditoria.
  - A imagem do tema precisa ser da loja e não estar excluída para salvar, e precisa estar pronta para publicar.
  - `GET /vitrine/loja` passou a trazer `tema`: o publicado ou o padrão (`versao: 0`), com as URLs das imagens. Logo que deixou de estar pronto vira `null` e banner nessa situação some. O JSON é validado de novo ao ler, e um formato inválido cai no padrão com aviso no log.
  - Semente: tema publicado (v1) para Aurora e Brisa, sem imagens.
  - Depois do `seguranca-revisor` (nada crítico nem alto), entraram estas mudanças:
    - A primária pede contraste de 3:1 sobre o fundo, por ser usada em links.
    - O texto recusa também caracteres invisíveis e separadores de linha (Cf, Zl e Zp).
    - Os objetos internos do tema ficaram estritos.
    - `cssDoTema` passou a receber só o recorte de estilo, então serve também ao `TemaVitrine`.
    - O histórico não guarda mais quem publicou. Isso fica só na auditoria, e assim nenhum dado pessoal vai para uma tabela imutável.
    - Salvar o rascunho agora é auditado (`tema.rascunho_salvo`, só a revisão).
    - Para publicar, a imagem precisa estar pronta e já ter as versões geradas.
    - As consultas filtram pela loja além do RLS.
    - A suíte de isolamento do banco ganhou os testes de escrita cruzada e de imutabilidade das 3 tabelas.
- **Pendente na 4c:** ~~envio e processamento de `imagens_loja`~~ (fatia 2 da 4c), rotas de histórico e "voltar à anterior" e a tela Aparência. **Na 4b:** consumidor de `tema.publicado` → revalidar `loja:{tenant}`.

### Fatia 4: `packages/ui` e `apps/loja` (Next.js)
- Criar `packages/ui`: tokens (variáveis com nomes estáveis, por exemplo `--loja-cor-primaria`) e componentes básicos (botão, campo, preço, seletor de grade tamanho/cor, selo esgotado). O painel adota o pacote depois, sem pressa.
- `apps/loja`: Next.js com SSR, mobile-first, porta 3002. `middleware` lê o Host e resolve a loja pela API. Rotas `/`, `/c/[slug]`, `/p/[slug]`, `/carrinho` e página de loja inexistente ou indisponível.
- **Cache por loja, sem estado local:**
  - Busca de dados com tags `loja:{tenantId}` e `produto:{tenantId}:{id}`, com revalidação por tempo (60 s) na 4a. A invalidação por evento chega na 4b.
  - `cacheHandler` do Next no Redis (o cache em disco quebraria com 2 réplicas). As chaves levam `tenant:{id}:`.
  - ~~CDN (Cloudflare) com `s-maxage` curto e `stale-while-revalidate`, variando por Host.~~ **Mudou (16/12/2026):** a CSP com nonce exige um HTML diferente a cada requisição, então o HTML não fica na CDN. A CDN guarda só `/_next/static` e as imagens. O cache fica nos dados da API (Redis, por loja). Páginas com carrinho e checkout ficam `private, no-store`.
- Imagens com `srcset` dos tamanhos já gerados, a principal com prioridade.
- Health checks (`/saude/vivo` e `/saude/pronto`), encerramento gracioso, Dockerfile, serviço `loja` no `docker-compose.apps.yml` e Caddy com `*.localhost` → loja.
- `.claude/launch.json`: entrada `loja`. Um `apps/loja/CLAUDE.md` curto com as regras da vitrine.
- CSP estrita desde já: `script-src 'self'` com nonce e sem scripts de terceiros. Pixel e GA4 entram depois, com consentimento.
- A fatia foi dividida em **4.1** (aplicação funcionando em dev) e **4.2** (cache no Redis, saúde, Dockerfile, compose, Caddy e fumaça com 2 réplicas).
- **Feito na 4.1 (16/12/2026):**
  - `packages/ui` (`@ecommerce/ui`): `Botao`, `Campo`, `Preco` ("de … por"), `SeletorGrade` (rádios nativos, valor esgotado desabilitado), `SeloEsgotado` e `Imagem` (`srcset` das versões prontas, prioridade opcional). CSS em `estilos.css` com as variáveis `--loja-*`, sem estilo inline.
  - `apps/loja` (porta 3002, `output: 'standalone'`): `proxy.ts` (o antigo middleware no Next 16) gera o nonce e a CSP (`script-src 'self' 'nonce-…' 'strict-dynamic'`, `style-src` com nonce, `img-src` só da origem das imagens, `frame-ancestors 'none'`, sem `unsafe-inline`; `unsafe-eval` só em dev). Sem `upgrade-insecure-requests`, que quebraria as imagens `http://` do armazenamento local (o HTTPS fica com o HSTS na borda). O proxy também sobrescreve qualquer `x-nonce` que venha do cliente.
  - Cliente da API (`src/lib/api-vitrine.ts`, só no servidor): assina o caminho depois da normalização do URL e valida cada resposta com o schema do contrato. 404 vira a página 404. Um vetor fixo de assinatura é testado na loja e na API.
  - **O cache do `fetch` do Next não serve aqui:** a chave dele inclui os cabeçalhos, e a assinatura muda a cada chamada. A 4.1 usa `unstable_cache` com a chave `[host, caminho]` e as tags `host:{host}` (dados da loja) e `loja:{tenantId}` (catálogo). As leituras em cache vão com o IP fixo `0.0.0.0`, para nada do visitante entrar no cache (a API não limita leitura por IP). As escritas da fatia 5 levam o IP real.
  - `subdominioDoHost` foi para o contrato: a API e a loja usam a mesma regra, e a loja nem chama a API com host de fora.
  - Fontes: o `next/font` gera um nome de família próprio. Por isso `PILHAS_FONTE` passou a usar `var(--loja-familia-*, "Nome")` (`VARIAVEIS_FONTE` no contrato), e a loja define as variáveis. Sem preload: só a fonte usada pelo tema é baixada.
  - Slug antigo responde **308** (`permanentRedirect` do Next), equivalente ao 301 para buscadores.
  - Rotas `/`, `/c/[slug]` (ordem e página pela URL, valor inválido cai no padrão), `/p/[slug]` (grade por opção, preço da variação mais barata com estoque) e `/carrinho` (`private, no-store`, conteúdo na fatia 5). Uma 404 única para loja inexistente, pendente ou suspensa e para página inexistente.
  - Depois do `seguranca-revisor` (nada crítico nem alto), entraram estas mudanças:
    - O proxy roda também nos prefetches, para que um `x-nonce` do cliente nunca chegue à renderização.
    - O 404 não fica em cache, então subdomínios inventados não enchem o cache local.
    - `Strict-Transport-Security` em produção.
    - O proxy lê a origem das imagens pela configuração validada.
    - A loja recusa a `CHAVE_VITRINE` de exemplo em produção.
    - O slug do redirecionamento é validado com `slugSchema` no contrato.
  - **Riscos aceitos e pendências da revisão:**
    - A vitrine não limita leitura por IP: vai para a borda (Caddy na 4.2, Cloudflare depois).
    - Falta `import 'server-only'` nos módulos com a chave: hoje nenhum componente de cliente os importa.
    - A suspensão de uma loja precisa invalidar `host:*` de todos os endereços dela (4b, junto com a rota de suspensão).
- **Feito na 4.2 (16/12/2026):**
  - **Mudou: cache próprio no Redis, sem `cacheComponents` nem `'use cache: remote'`.** O `cacheComponents` exigiria reorganizar todas as páginas em `Suspense` (o nonce torna tudo dinâmico), e o `cacheHandler` do Next trabalha com streams, tags implícitas e sincronização de tags a cada requisição. Um cache de dados com chaves explícitas é mais simples de auditar, e a 4b invalida apagando chaves direto no Redis, sem chamar a loja. O `unstable_cache` saiu (gravava no disco de cada réplica).
  - `src/lib/cache-vitrine.ts`: `host:vitrine:<host>` → id da loja (namespace global `host`, só o id, 60 s) e um hash por loja, `tenant:<id>:vitrine`, com um campo por Host e caminho da API (SHA-256 dos dois, TTL de 60 s por campo com `HEXPIRE`, teto de 1 h na chave, respostas acima de 512 KB não entram). Sem tags por produto: uma mudança de produto mexe também nas listas, então a 4b invalida a vitrine inteira da loja (`DEL tenant:<id>:vitrine`).
  - O dado lido do cache passa de novo pelo schema do contrato, e a loja em cache precisa conferir com o Host (mesmo id e subdomínio). Senão, vai à API.
  - Leituras iguais simultâneas na mesma réplica fazem uma chamada só à API. O 404 continua fora do cache.
  - Redis fora do ar, conectando ou com valor ilegível conta como ausência de cache: a página lê direto da API, e o aviso no log sai no máximo a cada 10 s. `REDIS_URL` é obrigatória em produção e opcional em dev.
  - Saúde: `/saude/vivo` e `/saude/pronto` (contratos `saudeVivoLojaRespostaSchema` e `saudeProntoLojaRespostaSchema`). O pronto falha só com configuração inválida. O Redis aparece no estado mas não derruba a réplica, e a API não entra (uma réplica da loja sair do ar porque a API caiu não ajuda ninguém). `/saude` fica fora do `proxy.ts`.
  - Encerramento gracioso: o servidor standalone do Next termina as requisições em andamento ao receber SIGTERM (sai com 143). O Caddy tenta outra réplica por até 5 s (`lb_try_duration`).
  - `apps/loja/Dockerfile` (standalone, usuário `node`, 304 MB), serviço `loja` no `docker-compose.apps.yml` e Caddy com `*.lojas.localhost` → loja (upstreams dinâmicos, como a API).
  - Fumaça `apps/loja/src/fumaca.spec.ts` (com `LOJA_URL_EXTERNA`): saúde, cada Host só com a própria loja em 20 requisições alternadas, nonce novo a cada resposta, 404 e carrinho `private, no-store`. Passou com 2 réplicas da API, do worker e da loja. Parar uma réplica da loja durante o tráfego: 60 de 60 respostas 200.
  - Depois do `seguranca-revisor` (nada crítico nem alto), entraram estas mudanças:
    - O campo do cache leva o Host além do caminho. O id da loja pode vir do índice (até 60 s) e o dado vem da API pelo Host; se um endereço passar para outra loja nessa janela, o dado gravado na chave antiga não aparece nos outros endereços dela.
    - O resultado do MULTI é conferido (o ioredis não lança erro por comando). Se algum comando falhar, o campo é apagado, para não ficar sem TTL.
    - O matcher do `proxy.ts` exclui só `/saude/vivo` e `/saude/pronto` exatos (e `favicon.ico` exato). Qualquer outro caminho sob `/saude` recebe a CSP.
  - **Requisitos de produção (da revisão):**
    - Redis 7.4 ou mais novo (`HEXPIRE`).
    - Cache da vitrine num Redis (ou instância) separado das filas e sessões, com `maxmemory` e `allkeys-lru`. Com o Redis único de hoje e `noeviction`, um robô varrendo páginas poderia encher a memória e travar as filas.
    - Usuário ACL próprio para a loja, só com `~host:vitrine:*` e `~tenant:*:vitrine` e os comandos usados. O carrinho fica no Redis da API: a loja não acessa `tenant:*:carrinho:*`. Hoje a loja, exposta à internet, tem acesso total ao Redis (sessões e filas).
    - Responder 404 na borda para `/saude/*` vindo de fora (mostra versão e estado do Redis; sem segredos).
    - Contêiner da loja com `read_only`, `cap_drop: [ALL]`, `no-new-privileges` e imagem base fixada por digest.
    - Limite de leitura por IP na borda (Cloudflare) e, se preciso, teto de chamadas simultâneas à API por réplica.
  - **Riscos e pendências:**
    - O `next/font/google` baixa as fontes no build. Um build no Docker falhou uma vez por falha de rede até `fonts.gstatic.com`. Para o CI, avaliar `next/font/local` com os arquivos no repositório.
    - O Caddy local não limita leitura por IP: a imagem oficial não traz o módulo. Fica para a borda de produção (Cloudflare).
    - Recriar todas as réplicas de uma vez (`--force-recreate`) derruba a loja por alguns segundos. A troca gradual é papel do orquestrador de produção.
- **Na 4b:** o consumidor de `tema.publicado` e dos eventos do catálogo apaga `tenant:<id>:vitrine`. Suspender a loja, trocar ou liberar um subdomínio apagam também `host:vitrine:<host>` dos endereços envolvidos e `tenant:<id>:vitrine`.

### Fatia 5: carrinho
- Guardado no **Redis** (`tenant:{id}:carrinho:{token}`, TTL de 7 dias renovado a cada uso). O carrinho é efêmero, e o pedido tira a foto dos itens no checkout.
- Token aleatório (32 bytes) em cookie `HttpOnly; Secure; SameSite=Lax` no host da loja, definido pela loja (BFF). Cada loja tem a própria origem.
- O carrinho guarda **só** `variacaoId` e quantidade. Preço, nome e disponibilidade são relidos do banco a cada leitura, e a resposta avisa sobre item indisponível ou preço alterado.
- Limites: até 50 linhas, até 20 unidades por linha e limite de escrita por IP.
- Rotas `/vitrine/carrinho` (ler, adicionar, alterar, remover) com contrato Zod. Server Actions na loja.
- **Sem reserva de estoque no carrinho**: a reserva acontece só no checkout (4b).
- Testes: token de uma loja não abre carrinho na outra, variação de outra loja é recusada, 2 réplicas.
- **Feito (16/12/2026):**
  - **Assinatura v2** (`vitrine-v2`): o texto assinado ganhou o SHA-256 dos bytes exatos do corpo e o token do carrinho (cabeçalho `x-vitrine-carrinho`, com formato conferido). A API lê o corpo bruto (`rawBody` do Nest), que o webhook da 4b também vai usar. O vetor fixo foi atualizado na loja e na API.
  - O `GuardOrigem` deixa passar as rotas com `METADADO_VITRINE`. Elas exigem a assinatura, que um navegador não produz; o CSRF fica com as Server Actions (o Next confere Origin com Host). As escritas do painel sem Origin seguem recusadas (teste).
  - API: `GET /vitrine/carrinho`, `POST /vitrine/carrinho/itens`, `PATCH` e `DELETE /vitrine/carrinho/itens/:variacaoId`, todas devolvendo o carrinho inteiro (`carrinhoVitrineSchema`), com `no-store`.
  - Chave `tenant:{id}:carrinho:{sha256 do token}`: um dump do Redis não entrega tokens usáveis. Um HASH com um campo por variação, gravado por script Lua (tetos de 50 linhas e 20 unidades e validade de 7 dias no mesmo passo, seguro com réplicas). Toda leitura renova a validade.
  - **Mudou:** além da quantidade, a linha guarda o preço visto ao adicionar, só para o aviso `preco_alterado`. O preço que vale é sempre o do banco.
  - A disponibilidade continua booleana: quantidade acima do saldo vira `disponivel: false` com o aviso `indisponivel`, e o item sai do subtotal. Adicionar esgotado dá 409; inexistente, inativo, rascunho, arquivado ou de outra loja, o mesmo 404. Linha cuja variação não existe mais na loja sai do carrinho na leitura.
  - Limites de escrita no `LimitesService` (os tetos estão nos ajustes da revisão, abaixo). A leitura não conta.
  - Loja: cookie `__Host-carrinho` em produção (`HttpOnly; Secure; SameSite=Lax; Path=/`, 7 dias) e `carrinho` sem `Secure` em dev. O token (32 bytes) nasce na primeira adição, numa Server Action.
  - Server Actions sem JavaScript: o formulário do produto manda o slug e a grade, e a action relê o produto e acha a variação no servidor. Os erros voltam por `?erro=`, de uma lista fechada. A página `/carrinho` tem quantidade, remover, avisos, subtotal e "Finalizar compra" desabilitado (4b).
  - IP do cliente: `SALTOS_PROXY`, contados da direita no `X-Forwarded-For` (0 em dev, 1 atrás do Caddy, obrigatório em produção). Sem proxy, vai `0.0.0.0`.
  - **Achado:** depois do `redirect` de uma Server Action, o Next renderiza o destino com um fetch interno à própria réplica (Host interno e Host original em `X-Forwarded-Host`). A loja só usa o `X-Forwarded-Host` quando o Host não é de loja, e pela mesma regra (`src/lib/host.ts`).
  - Testes: 17 e2e do carrinho (fluxo, tetos, corpo e token adulterados, avisos, limite por IP e isolamento entre lojas, inclusive por escrita direta no Redis), unitários de assinatura, IP, Host e grade, e fumaça com 2 réplicas (formulário sem JS, cookie, mesmo carrinho nas réplicas, outro Host não vê, Origin de fora recusada).
  - Depois do `seguranca-revisor` (nada crítico nem alto), entraram estas mudanças:
    - Limites: 60 escritas por carrinho, 120 por IP **na loja** (CGNAT não soma lojas) e 20 carrinhos novos por IP na loja. Sem o IP do cliente (`0.0.0.0`), só vale o teto por carrinho, com aviso no log: um balde único travaria a loja inteira.
    - Carrinho novo vale 24 h, e a primeira leitura pela página do carrinho estende para 7 dias. Robô que só adiciona não ocupa o Redis por 7 dias.
    - Cada assinatura de escrita vale uma vez (`SET NX` em `tenant:{id}:vitrine-assinatura:{assinatura}` por 2 min). Uma chamada copiada da rede interna não se repete.
    - O `GuardOrigem` exige também o caminho `/vitrine/` além do metadado.
    - `x-vitrine-carrinho`, `x-vitrine-ip` e `x-vitrine-assinatura` entraram no `redact` do log.
    - Linha do Redis com campo que não é UUID é descartada na leitura (antes quebraria a consulta).
    - O `proxy.ts` da loja recusa POST sem Origin (o Next aceita Server Action sem ele).
  - **Riscos aceitos e pendências da revisão:**
    - Com PATCH de 1 a 20 dá para descobrir o saldo exato até 20 unidades (o aviso `indisponivel`). Aceito: a mesma informação aparece no checkout; o limite por carrinho e por IP freia a varredura.
    - SQL cru (`tx.execute`) na consulta das variações do carrinho, parametrizado e com filtro de loja, como na listagem da fatia 2. Registrar a aprovação na decisão 0005.
    - Produção: a borda tem de sobrescrever `X-Forwarded-Host` e `X-Forwarded-For` e a loja não pode ser alcançada sem proxy. Com Cloudflare na frente do Caddy, configurar `trusted_proxies` do Caddy com as faixas da Cloudflare e `SALTOS_PROXY` igual ao número de saltos. Entra na decisão 0005.
    - `API_URL_INTERNA` em `http` pressupõe rede interna privada (registrar na 0005 ou exigir `https`).
    - Redis do carrinho junto com filas e sessões: avaliar instância separada com `maxmemory` e alerta (como o cache da vitrine).
    - Contador de itens no cabeçalho (exigiria uma chamada à API por página).
    - `import 'server-only'` continua pendente (o pacote não está instalado).

### Fecho da 4a
Decisão 0005, semente com tema para Aurora e Brisa, `seguranca-revisor` e fumaça com 2 réplicas da API e da loja.
- **Feito (16/12/2026):** decisão `docs/decisoes/0005-vitrine-carrinho.md`. A semente com tema já tinha entrado na fatia 3. A revisão transversal não achou nada crítico nem alto; as correções (`/vitrine` fora do endereço público da API, chaves distintas, formato único da `CHAVE_VITRINE`, nenhuma origem de loja no CORS, `IMAGENS_URL_PUBLICA` obrigatória na loja) e o que ficou registrado estão no fim da 0005.

---

## 4b: checkout, pedidos, estoque e outbox

### Fatia 1: publicador do outbox (worker)
- Pool próprio com o papel `sistema` (`DATABASE_URL_SISTEMA`, só no worker). Laço com `FOR UPDATE SKIP LOCKED` em lote, publica na fila `eventos` com `jobId` = id do evento (sem duplicata no BullMQ) e marca `publicado_em`.
- Ordem: o lote segue `criado_em`. Os consumidores são **idempotentes e guardados pelo estado** (por exemplo, `pedido.pago` sobre um pedido já pago não faz nada), o que torna a ordem estrita desnecessária. Fica registrado na decisão.
- Falhas repetidas → fila `eventos-problema`. A tela no Master fica para depois.
- Despachante por `tipo` para os consumidores registrados. Os eventos atuais do catálogo passam a ser entregues.
- Testes: Redis fora do ar → os eventos ficam pendentes e saem quando ele volta; 2 workers não publicam o mesmo evento duas vezes.
- **Feito (16/12/2026):**
  - `SISTEMA_DATABASE_URL` (no lugar do `DATABASE_URL_SISTEMA` previsto, no padrão das outras URLs) e `DB_POOL_SISTEMA_MAX` (2: publicador e saúde), só no worker (compose: `x-ambiente-worker`). Token `POOL_SISTEMA` restrito pelo lint a `src/infra/banco` e à saúde, que passa a conferir esse pool no `/saude/pronto` do worker.
  - `PublicadorOutbox` (`src/infra/banco/publicador-outbox.ts`): lote em transação com `FOR UPDATE SKIP LOCKED`, `addBulk` com `jobId` = id do evento e nome = tipo, tempo limite de 5 s no envio (com o Redis fora, a conexão do BullMQ espera sem limite), pausa de 5 s depois de falha. Para antes de fechar pools e filas (`beforeApplicationShutdown`). `OUTBOX_PUBLICADOR`, `OUTBOX_LOTE` e `OUTBOX_INTERVALO_MS` na configuração; os e2e desligam o laço e chamam `publicarLote()`.
  - `EventosWorkerModule.registrar([...consumidores])` (`src/infra/eventos`): filas `eventos` (8 tentativas, concluídos guardados por 24 h para o `jobId` não duplicar) e `eventos-problema` (sem consumidor), e o `DespachanteEventos`, que valida o job, abre o contexto da loja e entrega por tipo exato. Job malformado falha sem nova tentativa.
  - Primeiro consumidor, adiantado da fatia 5: `InvalidacaoVitrineConsumidor` apaga `tenant:<id>:vitrine` em `produto.*`, `estoque.alterado` e `tema.publicado` (a loja vem do contexto, nunca dos dados).

### Fatia 2: pedidos e reservas (banco, contrato e serviço)
- Tabelas (skill `nova-tabela-multitenant`):
  - `pedidos`: número sequencial por loja, status, totais, cliente em colunas mínimas, `chave_idempotencia` única por loja e `expira_em`.
  - `pedido_itens`: foto de nome, SKU, variação e preço.
  - `reservas_estoque`: pedido, variação, quantidade, `expira_em` e status `ativa`, `baixada` ou `liberada`.
  - `pagamentos`: provedor, id externo, valor, status e método.
  - `webhooks_recebidos`: provedor, id do evento externo único e corpo para auditoria, particionável por data.
- Máquina de estados do pedido: `aguardando_pagamento` → `pago` | `expirado` | `cancelado`. As transições ficam num só lugar.
- `EstoqueService.liberar(reserva)` e `baixar(reserva)`, com movimentação e evento, no mesmo padrão de `reservar`.
- Contratos `checkout` e `pedidos` em `packages/contratos`.
- **Feito (16/12/2026):**
  - Contratos em `packages/contratos/src/pedidos/` (status de pedido, reserva e pagamento, `VALIDADE_RESERVA_MIN`, `pedidoRespostaSchema` sem dado pessoal, `checkoutEntradaSchema` sem itens nem preço, `cpfSchema`, CEP, telefone e UF).
  - Migrações `0013_pedidos_tabelas` e `0014_pedidos_acesso`: `pedidos_numeracao` (contador por loja), `pedidos`, `pedido_itens`, `reservas_estoque`, `pagamentos` e `webhooks_recebidos`, com FKs compostas, RLS e só o papel `app` (sem DELETE; itens e webhooks imutáveis). `webhooks_recebidos` sem partição por ora (decisão 0006).
  - `EstoqueService.criarReserva`, `liberar`, `baixar` e `reservasDoPedido`, guardados pelo status da reserva; o lint restringe `reservasEstoque` ao `EstoqueService`.
  - Módulo `pedidos`: `transicoes-pedido.ts` (único lugar das transições) e `PedidosService.criar`, `buscar` e `transicionar`, dentro da transação de quem chama. Eventos `pedido.criado`, `pedido.pago`, `pedido.expirado` e `pedido.cancelado` sem dado pessoal.

### Fatia 3: checkout rápido (API e loja)
- **Dividida (16/12/2026):** 3a só na API, com plano detalhado em `docs/planos/etapa-4b-fatia-3a-checkout-api.md`; 3b é a página `/checkout` da loja, com CSP e Turnstile. O consumidor de `pedido.criado` vai para a fatia 4, junto com o adaptador de pagamento. A página manda `totalEsperadoCentavos`, e um total diferente dá 409 `total_alterado`.
- Compra sem conta: e-mail, nome, CPF, telefone e endereço. **Frete fixo de teste** (adaptador falso de frete com a mesma ideia de interface); o Melhor Envio fica para depois.
- **Idempotência:** a página de checkout gera uma `Idempotency-Key` (UUID) por tentativa. A API grava a chave com o hash do corpo. Mesma chave e mesmo corpo devolvem o mesmo pedido; mesma chave com outro corpo dá 422.
- **Criação numa única transação:** relê o carrinho e os preços, reserva cada item em ordem de `variacaoId` (evita deadlock) e, se algum faltar, desfaz tudo e devolve 409 com a lista. Grava o pedido, os itens, as reservas (`expira_em`: Pix 30 min, cartão 15 min) e o evento `pedido.criado` no outbox. Só depois apaga o carrinho.
- A cobrança **não** é criada na requisição (chamada a terceiro roda em fila). O consumidor de `pedido.criado` chama o adaptador, grava o `pagamento` e o evento `pagamento.criado`. A página do pedido consulta o status até o Pix aparecer.
- **3a feita (16/12/2026):** rotas de cotação de frete, checkout e leitura do pedido na API, migração `0015_pedidos_carrinho` e testes e2e. Detalhes na decisão 0006.
- **3b feita (16/12/2026):** plano em `docs/planos/etapa-4b-fatia-3b-checkout-loja.md`. Página `/checkout` e `/pedido/[id]` no grupo `(checkout)` da loja (layout mínimo, `private, no-store`, CSP estrita sem exceções), formulário sem JS com `useActionState`, CEP em cookie `HttpOnly`, assinatura v3 com a `Idempotency-Key` e o lugar do Turnstile (`VerificadorHumano` falso, recusado em produção). Fumaça com réplicas cria o pedido pelo formulário. O Turnstile real fica pendente na 0006.
- Limites por IP e CPF (`limites.service`) e lugar reservado para o Turnstile (desligado em desenvolvimento).
- **Sem código do lojista no checkout:** layout próprio só com logo e cores validadas, CSP estrita sem exceções, nenhuma seção, banner ou script do tema. Teste automatizado confere o cabeçalho CSP das rotas `/checkout`.

### Fatia 4: pagamento (adaptador falso) e confirmação
- **Dividida em 4a e 4b (17/12/2026), só Pix:** plano em `docs/planos/etapa-4b-fatia-4-pagamento.md`. O cartão (e os tokens de teste abaixo) espera o gateway real.
- **4a feita (17/12/2026):** interface `ProvedorPagamento`, provedor falso em `cobrancas_falsas`, consumidor de `pedido.criado` que cria a cobrança Pix fora de transação, migração `0016_pagamentos_pix`, cartão com 409 `metodo_indisponivel` e o código Pix na página do pedido. Detalhes na decisão 0006.
- **4b feita (17/12/2026):** simulação pela página do pedido (só com o falso), webhook assinado gravado com `pagamento.notificado` no outbox (em vez de fila própria), confirmação que consulta o provedor e deixa o pedido `pago`, `pagamento.divergente` para valor diferente ou pagamento tardio, e o validador do BR Code. Detalhes na decisão 0006.
- Interface `ProvedorPagamento` (skill `novo-adaptador-integracao`): `criarCobranca(chaveIdempotencia)`, `consultarCobranca(idExterno)` (estado real), `validarWebhook(cabecalhos, corpo)` e `estornar` (pode ficar sem uso por ora).
- `ProvedorPagamentoFalso`: estado em tabela própria (não em memória, por causa das réplicas). Pix devolve um código "copia e cola" fictício. Cartão aceita só tokens de teste (`tok_falso_aprovado`, `tok_falso_recusado`): **nenhum número de cartão passa por nós**, e os campos reais serão do gateway.
- Rota de simulação "pagar" só com `NODE_ENV != production` (recusa em produção, com teste). Ela dispara um webhook assinado.
- Webhook: valida a assinatura, grava em `webhooks_recebidos` (repetido é ignorado), responde 200 e enfileira a confirmação. O job chama `consultarCobranca` e só marca `pago` se valor, loja e transação conferem. Na mesma transação: reserva → baixa, pedido → `pago` e evento `pedido.pago`.

### Fatia 5: expiração e invalidação de cache
- Tarefa agendada no worker (repetível no BullMQ, com lock) a cada minuto: pega as reservas vencidas, **consulta o provedor antes de liberar** e então libera (pedido → `expirado`, evento `pedido.expirado`).
- Pagamento que chega depois da expiração: tenta reservar de novo. Sem saldo, marca divergência para estorno manual (registrar em `docs/` como pendência de conciliação).
- ~~Consumidor de `produto.*`, `estoque.alterado` e `tema.publicado` → apaga `tenant:<id>:vitrine`~~ (feito na fatia 1; a revalidação por rota HMAC e tags saiu na 4.2). Falta: suspender a loja, trocar ou liberar subdomínio apagam `host:vitrine:<host>` e `host:sub:*` dos endereços envolvidos.
- **Feito (17/12/2026), só expiração, pagamento tardio e reconsulta:** plano em `docs/planos/etapa-4b-fatia-5-expiracao.md`. Migração `0017_expiracao_pedidos` (papel `varredor_pedidos` e funções que listam só loja e id), fila `tarefas` com job scheduler do BullMQ no worker, expiração que consulta o provedor antes, `expirado → pago` com nova reserva e `pagamento.divergente` `sem_saldo`, e reconsulta das cobranças pendentes de pedidos expirados nas últimas 2 h (24 h no plano da fatia, reduzido na revisão). A invalidação de `host:*` ficou para a rota de suspensão do Master. Detalhes na decisão 0006.

### Testes-chave da 4b
- Concorrência: saldo 1 e 10 checkouts simultâneos → exatamente 1 pedido. Repetir com 2 réplicas da API.
- Idempotência: a mesma chave enviada 5 vezes em paralelo gera 1 pedido. Webhook repetido gera 1 confirmação.
- Valor divergente no provedor → pedido não fica pago.
- Expiração libera o estoque. Pagamento tardio segue o caminho descrito acima.
- Isolamento entre lojas para cada tabela nova, inclusive webhook com pedido de outra loja.
- 2 réplicas da API e 2 do worker com a suíte inteira.

### Fecho da 4b
Decisão 0006, `seguranca-revisor` (LGPD dos dados do cliente, segredos, CSP) e atualização das pendências das decisões 0002 e 0004.
- **Feito (17/12/2026):** decisão 0006 fechada (**Decidido**). A revisão transversal não achou nada crítico, alto ou médio; os baixos estão nas pendências da 0006. Entraram as duas pendências pequenas da 0006: `tenant_id` nas consultas de estoque (defesa em profundidade) e `server-only` na loja. Pendências da 0002 e da 0004 atualizadas (resolução Host → loja e rotas públicas da vitrine, feitas na 4a). Próxima: **4c**.

---

## Fora da Etapa 4
Busca (Typesense), domínio próprio (tabela `dominios` e Cloudflare for SaaS), gateways reais (Mercado Pago e Asaas), Melhor Envio, e-mail transacional, pixel e GA4, tela de problemas do outbox no Master e conciliação.

## Decidido em 16/12/2026
1. Carrinho no **Redis** (TTL de 7 dias). Carrinho abandonado e migração para o Postgres ficam para depois, se forem necessários.
2. A loja chama a API **pelo servidor (BFF)**, com Host e IP em cabeçalhos assinados por HMAC. Sem CORS para os domínios das lojas.
3. Validade da reserva: **Pix 30 min, cartão 15 min**, fixa na plataforma (não configurável por loja por ora).
4. Telas do painel (Aparência e Pedidos) numa **etapa 4c**, depois da 4b.

---

## 4c: telas do painel

Decidido com o usuário em 17/12/2026: pedidos primeiro; `pedidos.ler` para os 4 papéis; CPF sempre mascarado e sem filtro por CPF. Decisões em `docs/decisoes/0007-painel-4c.md`.

1. **Pedidos** (lista e detalhe, só leitura). Plano: `docs/planos/etapa-4c-fatia-1-pedidos.md`. **Feito (17/12/2026).**
2. Envio e processamento de `imagens_loja` (logo e banners), só API. Plano: `docs/planos/etapa-4c-fatia-2-imagens-loja.md`. **Feito (17/12/2026).**
3. Histórico do tema e "voltar à anterior", só API. Plano: `docs/planos/etapa-4c-fatia-3-historico-tema.md`. **Feito (17/12/2026).**
4. Tela Aparência, dividida em 17/12/2026:
   - **4a:** edição, imagens, banners, prévia por maquete e publicação. Plano: `docs/planos/etapa-4c-fatia-4a-tela-aparencia.md`. **Feito (17/12/2026).**
   - **4b:** histórico na mesma tela (lista, ver e restaurar). Plano: `docs/planos/etapa-4c-fatia-4b-historico-tela.md`. **Feito (17/12/2026).**

A 4c fecha a etapa 4. Próxima: **etapa 5** (pagamentos, frete e fiscal; ARQUITETURA, "Etapas"), planejada numa sessão própria.
