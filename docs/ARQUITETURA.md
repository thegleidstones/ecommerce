# Plataforma SaaS de e-commerce: arquitetura (v0.4)

Data: 15/12/2026. Status: análise e estruturação, pronto para iniciar a Etapa 0 no Claude Code.

Legenda: **[Decidido]**, **[Recomendado]**, **[Pendente]**.
Preços, limites e regras de terceiros mudam: confirmar nas fontes oficiais antes de decidir. Valores em dólar são estimativas.

**O que mudou desde a v0.1**

- **(v0.4)** Camada comercial: site, cadastro e contratação em self-checkout, módulo de assinaturas (cobrança da plataforma), criação automática da loja e onboarding (seção 8.11). Fase própria de lançamento comercial no roadmap.
- **(v0.3)** Regras de prontidão para separar os serviços em servidores diferentes no futuro, ordem da separação e custos da mudança (seção 10).

- Painel do lojista e painel Master passam a ser **aplicações estáticas** na Cloudflare, sem servidor próprio. Só loja (SSR), API e worker têm servidor.
- Estrutura em **monorepo** (pnpm workspaces e Turborepo) e estratégia de **deploy com imagens Docker**.
- **Domínios:** subdomínio por loja e domínio próprio via Cloudflare for SaaS.
- **Estágios de infraestrutura** (pilotos, lançamento, crescimento, escala), com a configuração barata dos pilotos (VM única).
- Decisão sobre onde rodar o Next.js (contêiner agora, Workers depois, só para a loja).
- Princípios de modelagem do catálogo (todo produto tem variação).
- Nova seção de **revisão: gargalos e lacunas**.
- Etapas de execução no Claude Code.

---

## 1. Contexto e metas

- **Produto:** plataforma SaaS onde lojistas criam e gerenciam lojas virtuais. Foco inicial em **confecção, roupas e acessórios**.
- **Público:** lojistas pequenos e médios, sensíveis a custo. Concorrentes cobram mensalidades de R$ 50 a R$ 200. O custo de servidor no início é o maior gargalo do negócio.
- **Metas de clientes (lojistas):** ano 1 com 50; ano 2 com 100 a 200; ano 5 com 500 a 1.000.
- **MVP:** 5 clientes piloto, cerca de 60 dias sem cobrança.
- **Time inicial:** 4 pessoas (2 seniores e 2 plenos, que também cuidam de qualidade e projeto), com experiência em nuvem, back-end, banco, Redis, Typesense e front-end.
- **Plano de uso:** Claude Pro no Claude Code, com limites de uso a economizar.

**Princípios**

1. Começar simples e evoluir por fases. Decidir cedo o que é caro de mudar (modelo de dados, isolamento) e deixar evoluir o resto.
2. Pagar pouco no início sem comprometer o futuro: mesmas imagens Docker em todos os estágios.
3. Nunca perder dado de pedido, pagamento ou nota.
4. Isolamento total entre lojas.
5. Tudo que depende de terceiros roda em fila e é repetível com segurança (idempotência).
6. Cada integração é um adaptador trocável, configurado pelo lojista no painel.

---

## 2. Stack

| Camada | Escolha |
|---|---|
| Front-end | React com Next.js. **Loja** com renderização no servidor (SSR, para SEO). **Painel do lojista e Master** como aplicações estáticas (exportação estática ou Vite) que falam com a API. **[Recomendado]** |
| Back-end | NestJS (TypeScript) em **monólito modular**, com Fastify. Sem microsserviços por ora. **[Recomendado]** |
| Banco | PostgreSQL gerenciado, isolamento por loja com Row Level Security (RLS). **[Recomendado]** |
| Cache e filas | Redis: cache com validade e filas com BullMQ (`noeviction`). Instâncias separadas antes do lançamento comercial. **[Recomendado]** |
| Busca | Busca do Postgres no MVP; **Typesense** com índice por loja na Fase 2. **[Recomendado]** |
| Imagens e CDN | Cloudflare: CDN, WAF, domínios próprios dos lojistas (Cloudflare for SaaS), hospedagem dos painéis estáticos e R2 para imagens. **[Recomendado]** |
| Nuvem | AWS **ou** GCP, região de São Paulo, tudo em uma só nuvem. **[Pendente]** |
| Supabase | Só como Postgres comum, se usado. Sem depender de login nem de Edge Functions deles. **[Recomendado]** |
| Contêineres | Docker. Pilotos: Docker Compose em uma VM. Depois: serviço gerenciado (ECS Fargate ou Cloud Run). Sem Kubernetes por ora. **[Recomendado]** |
| Repositório | Monorepo com pnpm workspaces e Turborepo (seção 4). **[Recomendado]** |
| Site comercial e contratação | `apps/site` estático (Next.js exportado ou Astro) na Cloudflare; cadastro e assinatura em rotas públicas do `apps/painel`; cobrança recorrente pelo módulo `assinaturas` da API (Asaas, com Stripe como alternativa para cartão internacional). **[Recomendado]** |

**Por que NestJS:** estrutura modular, TypeScript de ponta a ponta com o front, ecossistema maduro (BullMQ, ORMs, validação). O gargalo do sistema nunca será o framework, e sim o banco e os picos. Tarefas pesadas (imagem, PDF) ficam em workers.

**Onde rodar o Next.js da loja [Recomendado]:** contêiner na nuvem no MVP, com Cloudflare na frente fazendo cache por loja. A loja é mantida portável (sem APIs exclusivas de Node) para, quando o volume justificar, ser testada nos Workers da Cloudflare (adaptador OpenNext). O adaptador costuma ficar atrás das novidades do Next.js e tem limites de tamanho e de cache do ISR, então só vale migrar com ganho comprovado. Para o público no Brasil, a vantagem de borda global pesa pouco.

---

## 3. Visão geral

```
Comprador (loja)    Lojista (painel)    Equipe (Master)
       |                   |                   |
   Cloudflare: CDN, WAF, domínios próprios, R2 (imagens)
   Site comercial (estático)  Painel do lojista (estático)
                  Master (estático)
                           |
         VM única (Docker Compose), nos pilotos
   Loja (Next.js, SSR) | API NestJS | Worker | Redis
                           |
       Postgres gerenciado (backup, RLS por loja)
                           |
   Pagamentos | Frete | Fiscal | Marketplaces | Anúncios
                  | WhatsApp e e-mail
```

Módulos da API: lojas e planos, catálogo, pedidos, pagamentos, frete, notas fiscais, marketplaces, marketing, notificações, temas, imagens, relatórios, assinaturas.

Workers (filas): imagens, NF-e, etiquetas, avisos, sincronização, eventos de anúncios.

---

## 4. Monorepo **[Recomendado]**

```
raiz/
  apps/
    api/       NestJS (inclui as migrações do banco)
    loja/      Next.js, vitrine do comprador (SSR)
    painel/    painel do lojista (estático)
    master/    painel Master (estático)
    site/      site comercial (estático)
  packages/
    contratos/ schemas (Zod) e tipos compartilhados
    ui/        componentes e variáveis de design
    config/    ESLint e TypeScript
  infra/       docker compose e infraestrutura como código
  docs/  .claude/  CLAUDE.md
```

- **Contrato primeiro:** todo dado que trafega entre API e telas é definido em `packages/contratos`. API e formulários usam o mesmo schema, e o TypeScript aponta tudo que precisa mudar.
- Mudança que atravessa camadas (banco, API, telas, busca, feeds, fiscal) segue a skill `novo-campo-ponta-a-ponta`.
- Turborepo roda lint, testes e build só do que mudou.
- Abrir o Claude Code sempre na raiz. Cada app pode ter o próprio `CLAUDE.md`.

---

## 5. Multi-tenant e segurança **[Decidido]**

- `tenant_id` em todas as tabelas, com RLS. A aplicação usa um papel que **não ignora** as regras, e o contexto da loja é definido por transação (`set_config('app.tenant_id', valor, true)`, equivalente ao `SET LOCAL`), principalmente se houver pooler.
- O mesmo vale para os demais componentes:
  - **Redis:** chaves sempre com a loja (`tenant:{id}:...`).
  - **Typesense:** o navegador recebe só chaves de busca limitadas à loja.
  - **R2:** pastas por loja e links assinados de curta duração.
  - **Filas:** todo job carrega a loja. Job sem loja falha antes de tocar no banco.
- Campo "banco da loja" no cadastro, como seguro barato para isolar clientes grandes no futuro.
- **Segredos** (chaves de gateways, certificados A1, tokens): criptografia por envelope com KMS, nunca em log, acesso restrito e 2FA no Master.
- Teste de invasão antes do lançamento comercial.
- **LGPD:** plataforma como operadora e lojista como controlador, previsto em contrato. A exclusão de dados convive com a guarda fiscal dos XMLs.

### Testes de isolamento (obrigatórios no CI)

1. **Banco:** teste que lista as tabelas com `tenant_id` e falha se alguma não tiver política. A loja A não lê, altera nem apaga dado da B; gravar com `tenant_id` da B é rejeitado; sem loja definida nada aparece.
2. **Conexões compartilhadas:** muitas requisições paralelas alternando lojas, conferindo que nunca surge dado cruzado.
3. **API:** com duas lojas de dados marcados, percorrer todas as rotas autenticado como A, tentando acessar IDs da B (espera 403 ou 404).
4. **Redis e filas:** chaves com prefixo da loja e jobs sempre com a loja.
5. **Typesense:** chaves já limitadas e teste tentando filtrar outra loja.
6. **Arquivos:** caminho por loja e links assinados.
7. **Suporte (Master):** a sessão enxerga só a loja escolhida, e todo acesso gera auditoria.
8. **Revisão:** SQL cru só com aprovação.

---

## 6. Painéis

### Painel Master (equipe da plataforma)

**Separado do painel do lojista [Decidido]**, mesmo com pouco tráfego, por segurança:
- O código do Master não vai no pacote que o lojista baixa, e uma falha de permissão no painel do lojista não expõe funções administrativas.
- Login, tokens (audiência diferente) e sessão próprios, 2FA obrigatório e, se possível, acesso restrito por IP ou pelo Cloudflare Access.
- Deploy independente: um erro no painel do lojista não derruba a administração.
- Como é estático, a separação custa praticamente zero. A **API é única**: as rotas do Master ficam em módulo próprio, com guards próprios.

Funções:
- Cadastro, ativação e suspensão de lojas, planos e limites, recursos liberados por loja (feature flags), busca por nome, domínio ou CNPJ e visão da saúde de cada loja (pedidos, erros, integrações).
- Papéis da equipe: suporte, financeiro, administrador, somente leitura.
- Assinaturas e métricas do negócio: assinaturas ativas, testes em andamento, inadimplentes, cupons, receita recorrente, cancelamentos e uso por loja; edição dos planos sem deploy (seção 8.11).
- **Acesso assistido (premissa básica):** a equipe filtra as lojas e abre o painel do lojista numa **sessão própria, no navegador da equipe** (não é acesso remoto ao computador do cliente), enquanto o cliente usa o painel dele ao mesmo tempo.
  - **Edição liberada** para quem tem permissão (por exemplo, configurar o frete do cliente, salvar e pedir que ele teste).
  - Registro do motivo (por exemplo, número do chamado), duração limitada e faixa de aviso "Acesso de suporte".
  - Tudo auditado e marcado "alterado pela equipe de suporte"; o lojista vê no histórico e pode ser avisado.
  - Segredos nunca são exibidos, só substituídos. Ações sensíveis (excluir loja, trocar e-mail ou senha do dono, exportar dados de clientes, dados financeiros) exigem permissão extra.
  - Edição simultânea tratada com controle de versão (aviso de conflito).
- Compartilhamento de tela com o cliente (ver o que ele vê): **[Pendente]**, fase posterior e sempre com autorização dele.

### Painel do lojista

- Aplicação **estática** (Next.js com exportação estática ou Vite), servida pela Cloudflare. Requisições a arquivos estáticos são gratuitas e ilimitadas na Cloudflare (confirmar limites vigentes).
- Produtos, pedidos, vendedores, integrações (pagamentos, frete, fiscal, marketplaces, marketing, WhatsApp), aparência da loja, relatórios e perfil do contador. Mobile-first.
- Sessão por cookie definido pela API (por endereço, `SameSite`) com proteção contra CSRF e CORS restrito às origens dos painéis.

### Loja (vitrine pública)

- Next.js com SSR, uma única aplicação para todas as lojas: identifica a loja pelo endereço acessado (Host) e carrega tema e catálogo.
- Cache e invalidação por loja, totalmente responsiva (mobile-first).
- É a parte com mais tráfego (10 a 100 vezes o dos painéis), então concentra a atenção de desempenho.

---

## 7. Domínios das lojas

### Subdomínio por loja **[Decidido]**

- `minhaloja.seudominio.com.br`, e não caminhos (`seudominio.com.br/minhaloja`).
- **Motivos:** isolamento de cookies e scripts entre lojas (com caminhos, todas dividem a mesma origem), migração sem dor para domínio próprio (com caminho, a URL muda por inteiro e custa posição no Google), reputação separada e configuração mais simples de pixels, verificação de domínio e firewall por endereço.
- Registro DNS curinga (`*.seudominio.com.br`) para a aplicação da loja. Reservar nomes: `www`, `api`, `painel`, `master`, `admin`, `mail`, `status`, `docs`.
- Considerar um domínio exclusivo para as lojas, distinto do institucional, para isolar reputação.

### Domínio próprio do lojista **[Recomendado]**

- **Cloudflare for SaaS (custom hostnames):** os primeiros 100 domínios são incluídos e, acima disso, há cobrança por domínio (cerca de US$ 0,10 por mês cada; validar). Com 1.000 lojas, todas com domínio próprio, seria cerca de US$ 90 por mês.
- **Configuração única:** origem de destino (fallback origin) protegida pela Cloudflare e endereço de destino (CNAME) para os lojistas apontarem.
- **Passo a passo no painel ("Domínio próprio"):**
  1. O lojista informa o domínio (por exemplo, `www.minhaloja.com.br`).
  2. A API cria o custom hostname pela API da Cloudflare.
  3. O painel mostra as instruções de DNS (CNAME e, se pedido, TXT para provar a posse).
  4. O sistema consulta o status até ficar ativo; o certificado HTTPS é emitido sozinho.
  5. Com o domínio ativo, ele vira o endereço principal e o antigo redireciona para o novo (301).
- **Domínio já no ar em outra plataforma:** validar a posse e emitir o certificado antes de trocar o CNAME, para a troca ocorrer sem queda.
- **Domínio raiz** (sem `www`): apontar por CNAME exige suporte do DNS do cliente, e o proxy do domínio raiz é um complemento de plano Enterprise. Recomendar `www.` ou `loja.` como endereço principal e redirecionar o raiz no provedor do domínio.
- **No sistema:** tabela `dominios` (endereço, loja, status, principal, verificação), cache no Redis (endereço para loja), página própria para domínio desconhecido ou loja suspensa, ativação só após comprovar a posse (evita tomada de domínio), remoção com volta ao subdomínio. Canonical, sitemap e verificação nas plataformas de anúncio usam o endereço principal.
- No plano, domínio próprio pode ser um recurso liberado a partir de certa faixa.

---

## 8. Módulos e integrações

Todas seguem o mesmo padrão: **adaptador por provedor** com interface comum, credenciais por loja e criptografadas, teste de conexão, status de saúde, fila com repetição e idempotência.

### 8.1 Catálogo de produtos **[Decidido]** (especificação completa em `docs/modulos/produtos.md`)

- **Todo produto tem pelo menos uma variação.** Produto sem tamanho ou cor tem a variação "Única". Carrinho, pedido, estoque e nota apontam sempre para uma variação (SKU).
- **Preço, estoque, GTIN, peso e dimensões ficam na variação.** O produto mostra "a partir de" o menor preço ativo.
- Dinheiro em centavos (inteiro), UUID e `tenant_id` em tudo. Estoque por saldo e movimentações imutáveis. Exclusão lógica. Slug estável, com redirecionamento 301 ao mudar.
- Campos fiscais previstos no produto (NCM, CEST, origem, unidade).
- Múltiplas imagens por produto, opcionalmente ligadas a uma cor. Opções de variação (Tamanho, Cor) reaproveitáveis por loja. Geração de variações em massa (matriz) e edição em massa de preço e estoque.
- Evolui por fatias: campos extras entram como colunas opcionais, atributos de marketplace ficam em `atributos jsonb` até se provarem importantes.

### 8.2 Pagamentos **[Recomendado]**

- **Provedores:** Mercado Pago e Asaas no MVP; depois Pagar.me e InfinitePay. O dinheiro vai direto para a conta do lojista.
- **Conexão:** Mercado Pago por OAuth; os demais por chave de API. A InfinitePay usa checkout hospedado e exige confirmação do pagamento na API.
- **Regras:**
  - Cartão tokenizado no gateway, nunca guardado por nós.
  - O pedido só vira "pago" após conferir valor, loja e transação na API do provedor.
  - Webhooks idempotentes e validados.
  - Limites de tentativas por IP, CPF e cartão e proteção contra teste de cartões no checkout (por exemplo, Turnstile).
  - Conciliação diária.
  - Fluxo de estorno, chargeback e devolução de Pix (MED), guardando provas de entrega.
- A responsabilidade por chargeback deve constar nos termos (validar com advogado).

### 8.3 Frete **[Recomendado]**

- **Melhor Envio** primeiro (cotação, etiqueta, J&T incluída); depois SuperFrete e Frenet. Correios direto para lojistas com contrato próprio.
- Cache curto da cotação no Redis e frete de contingência se o provedor cair.
- Evitar etiqueta duplicada (procurar o envio pelo número do pedido antes de repetir). Avisar o lojista quando o saldo da carteira for insuficiente.
- DC-e (declaração de conteúdo eletrônica) para envios sem nota. Peso e dimensões obrigatórios no cadastro.

### 8.4 Fiscal **[Recomendado]**

- **API fiscal de terceiros** (Focus NFe, NFe.io, PlugNotas, Notaas ou Nuvem Fiscal); cada lojista é um CNPJ emitente. Pedir propostas e testar na homologação; negociar condição de piloto. O custo costuma crescer por CNPJ e entra nos planos.
- **NF-e** para vendas online com entrega. **NFC-e em stand-by**, mas a modelagem deixa espaço (CSC, série própria, documento separado).
- **Painel do lojista:** certificado A1 (.pfx) criptografado com alerta de vencimento (30, 15 e 7 dias), dados da empresa (CNPJ, inscrição estadual, regime, endereço), ambiente (homologação ou produção), série e numeração inicial.
- **Tributação para confecções:**
  - Cadastro fiscal por produto: NCM, origem, CFOP, CST/CSOSN, CEST e GTIN.
  - Variações herdam do produto principal.
  - Regras por regime (Simples Nacional, Lucro Presumido) e por operação (venda, devolução, troca, bonificação).
  - A substituição tributária varia por estado: o contador do cliente valida as regras.
  - Campos de IBS e CBS da reforma tributária já no cadastro (confirmar prazos vigentes).
- **Fluxo:** pedido pago, fila, emissão, webhook de autorização, XML e DANFE no R2, envio ao comprador e uso dos dados na etiqueta de frete.
- Cancelamento, carta de correção, inutilização de numeração, devolução, contingência, rejeições em linguagem simples, cópia própria dos XMLs.
- Perfil de acesso do contador com exportação mensal dos XMLs.

### 8.5 Marketplaces **[Recomendado, plano premium]**

- Mercado Livre primeiro; depois Shopee e TikTok Shop. **Abrir cedo os pedidos de aprovação** (a Shopee exige produto funcionando; o TikTok Shop exige cadastro de parceiro e confirmação da cobertura da API no Brasil).
- Aplicações do Mercado Livre e do Mercado Pago devem ser separadas.
- **Envio em lote, não item a item:**
  1. O lojista escolhe o marketplace e filtra por categoria, coleção ou tag.
  2. Aparece a grade de produtos com checkboxes (por exemplo, enviar 7 de 10) e "selecionar todos".
  3. A categoria interna é mapeada **uma vez** para a do marketplace, e o vínculo é reaproveitado.
  4. Validação prévia mostra atributos obrigatórios faltando, com correção em massa.
  5. Regras de preço por canal (acréscimo para cobrir comissão).
  6. Envio em fila, com progresso e relatório de erros por item; reenvio só dos que falharam.
- O produto é único no sistema e cada publicação é um registro à parte (status, categoria mapeada, atributos, preço próprio, ID externo).
- Estoque central atualizado por eventos, pedidos importados, NF-e e expedição pelas regras do canal, renovação automática de tokens e respeito a limites de requisições.

### 8.6 Marketing e anúncios **[Recomendado]**

- **Medição pelo navegador e pelo servidor ao mesmo tempo**, com o mesmo `event_id` para deduplicar (Meta, TikTok, Google/GA4).
- O evento de **compra sai do servidor** quando o pagamento é confirmado (cobre Pix e boleto pagos depois).
- Um único `dataLayer` no front com os eventos padrão de e-commerce; scripts de terceiros carregados depois da página; consentimento LGPD (Consent Mode v2).
- Worker na fila envia os eventos, com dados pessoais em hash e normalizados; `fbp`, `fbc`, `gclid`, `ttclid` e UTMs guardados no pedido.
- Tela "Marketing" no painel: pixel e token da Meta, GA4, Google Ads, TikTok, Tag Manager, com teste de conexão e domínio próprio verificado.
- **Feeds de catálogo** por loja (Meta, Google Merchant Center, TikTok), com variações de tamanho e cor.

### 8.7 WhatsApp e e-mail **[Recomendado]**

- Módulo de notificações dirigido por eventos (pedido criado, pago, etiqueta, enviado), com provedores **trocáveis por loja**:
  1. **E-mail:** padrão e gratuito, sempre disponível como reserva (provedor, SPF, DKIM e DMARC a definir).
  2. **Link wa.me:** botão "Acompanhar pelo WhatsApp" na confirmação, iniciado pelo comprador (custo e risco zero).
  3. **Conexão por QR code não oficial** (por exemplo WAHA): gratuita, opcional.
  4. **API oficial da Meta** (Tech Provider e Embedded Signup): o lojista conecta a própria conta no painel e paga a Meta diretamente.
- **Opção 3, cuidados:**
  - Termo de aceite com data e hora, deixando claro que é não oficial, pode ser bloqueado e não é garantido.
  - Número exclusivo da loja, só mensagens de pedido para quem comprou, volume baixo, opção de sair.
  - Monitoramento: se a conexão cair ou der erro repetido, pausa a loja e o e-mail assume.
  - Sessões em Postgres, serviço fechado à internet, várias instâncias conforme crescer.
  - Uso de via não oficial viola os termos do WhatsApp: validar o risco jurídico para a plataforma com advogado.
- Pedir cedo a verificação do negócio e a revisão do app na Meta (opção 4). Preços e regras da API oficial mudam: consultar a tabela atual.

### 8.8 Imagens **[Recomendado]**

- Envio direto ao R2 por URL assinada; worker valida e gera 3 ou 4 tamanhos em WebP **no upload** (custo previsível, mais barato que transformar na hora).
- Entrega por domínio próprio com cache longo e versão no nome do arquivo. No front: `srcset`, carregamento sob demanda e prioridade para a foto principal.

### 8.9 Personalização da loja **[Recomendado]**

- **Tema por loja como dados:** variáveis de design (cores, fontes, logo, bordas).
- **Página como lista de seções em JSON** (banner, carrossel de produtos, coleção, texto, vídeo, depoimentos), renderizada pelo Next.js.
- Cabeçalho e rodapé com 3 a 5 modelos prontos, banners e carrosséis.
- Rascunho, pré-visualização, publicação, histórico de versões e volta à anterior. Loja pré-renderizada, cache limpo só ao publicar.
- **Fases:** (1) identidade e blocos básicos; (2) construtor de página inicial; (3) CSS escopado; (4) HTML sanitizado; (5) JavaScript isolado e modelos completos.
- **Código próprio do lojista nunca no checkout** (CSP e campos de cartão hospedados pelo gateway). Modo seguro para restaurar se o lojista quebrar a página.

### 8.10 Planos **[Pendente, detalhes depois]**

- Planos como **dados**: código interno fixo (por exemplo `start`), nome editável, recursos liberados e limites numéricos (produtos, notas por mês, usuários, armazenamento, integrações). Exceções por loja.
- Um **único ponto** na API responde "esta loja pode fazer isso?". Limite brando (aviso em 80% e 100%) e rígido só na ação nova. **Checkout e vendas nunca são bloqueados.**
- No downgrade, nada é apagado. Limitar o que tem custo variável (notas, imagens, usuários, domínios, integrações). Marketplaces como recurso do plano premium.
- Cobrança da mensalidade da plataforma é o módulo `assinaturas` (seção 8.11).
- Amarrar os limites ao custo por loja (API fiscal por CNPJ, infraestrutura, suporte).

### 8.11 Site comercial, cadastro e assinaturas (self-checkout) **[Recomendado]**

**Objetivo:** o cliente conhece o produto, escolhe o plano e contrata sozinho, no menor tempo possível. É necessário antes do lançamento comercial. Os pilotos são criados manualmente pelo Master.

**Site comercial (`apps/site`)**
- Aplicação estática na Cloudflare, em `seudominio.com.br`. Next.js com exportação estática (mesma stack) ou Astro (mais leve). Sem servidor.
- Seções: promessa e botão de contratar; demonstração (uma loja de exemplo no ar); benefícios (Pix e cartão, frete e etiqueta, nota fiscal, WhatsApp, marketplaces); como funciona em 3 passos; planos e preços (mensal e anual); depoimentos dos pilotos; perguntas frequentes; termos, privacidade e contato (botão de WhatsApp).
- Velocidade e SEO, pixel, GA4 e consentimento. Eventos de funil: ver planos, iniciar cadastro, plano escolhido, cadastro concluído, pagamento confirmado. UTMs e identificadores de clique guardados na conta.

**Cadastro e contratação (rotas públicas do `apps/painel`)**
- `/cadastro` e `/assinar`, com o plano vindo do site (`?plano=`). Quem paga já está dentro do produto, sem redirecionamento.
- Fluxo: (1) plano; (2) conta (e-mail e senha, com confirmação por e-mail); (3) nome da loja, com verificação do subdomínio em tempo real, e CPF ou CNPJ para cobrança; (4) pagamento (Pix Automático, cartão ou boleto) ou início do período de teste; (5) loja pronta e checklist de primeiros passos.
- Poucos campos, tudo em uma tela no celular, progresso salvo (o e-mail já vira um contato) e validação de CPF e CNPJ.

**Módulo `assinaturas` (API)**
- Cobrança recorrente da mensalidade, em **conta própria da plataforma**, separada das contas de pagamento dos lojistas.
- Provedor recomendado: **Asaas** (assinaturas com boleto, Pix e cartão; Pix Automático, o débito recorrente do Banco Central, lançado em janeiro de 2026). Stripe como alternativa para cartão internacional. As taxas do Pix Automático são bem menores que as do cartão (confirmar valores com o provedor), o que pesa na margem de mensalidades de R$ 50 a R$ 200.
- Ciclo de vida: período de teste, régua de cobrança (lembretes e nova tentativa), suspensão por inadimplência com carência (nunca apagar dados) e reativação, upgrade na hora com valor proporcional, downgrade no próximo ciclo, cancelamento pelo próprio cliente, cupons de lançamento e plano anual.
- Webhooks validados e confirmados na API, com idempotência. O estado da assinatura alimenta o ponto único de limites e recursos dos planos.
- Aceite dos termos de uso e do contrato registrado (data, hora e IP). A NFS-e da mensalidade depende do município e do contador (emissão por API fiscal de serviço ou pelo provedor; validar).

**Criação automática da loja (provisionamento)**
- Job idempotente disparado quando o pagamento é confirmado ou o teste começa: cria a empresa (tenant), o usuário dono, o plano, o subdomínio, o tema padrão e dados de exemplo, e envia o e-mail de boas-vindas.
- Proteção contra abuso: Turnstile, e-mail confirmado, limites por IP e por CPF ou CNPJ (evita testes grátis repetidos) e lista de nomes reservados.

**Onboarding guiado:** checklist no painel (cadastrar produto, configurar pagamento, frete, fiscal e domínio), tutoriais curtos e acompanhamento do funil de ativação (quantas lojas chegam à primeira venda).

**Master:** assinaturas ativas, testes em andamento, inadimplentes, cupons, receita recorrente, cancelamentos e edição dos planos sem deploy.

**Infraestrutura:** site e cadastro são estáticos na Cloudflare e usam a mesma API (endpoints públicos com limite de requisições e Turnstile). Nenhum servidor novo e custo adicional praticamente zero.

---

## 9. Confiabilidade

### Outbox (nenhum evento se perde)

- Ao gravar o pedido, grava-se na **mesma transação** um registro de evento (loja, tipo, dados e chave única).
- Um processo de sistema (papel próprio, que enxerga todas as lojas) lê os eventos pendentes (`FOR UPDATE SKIP LOCKED`), publica na fila e marca como publicado.
- Todo consumidor é **idempotente** e **guardado pelo estado**: a ordem entre eventos não é garantida, nem a do mesmo pedido (decisão 0006). Falhas repetidas vão para uma fila de problemas visível no Master.
- Se o Redis cair, os eventos ainda estão no banco e são republicados.

### Estoque

- Saldo por variação e movimentações imutáveis.
- **Reserva no checkout com validade**, que vira baixa quando o pagamento é confirmado e é liberada se o Pix expira ou o pedido cai. A reserva é um único `UPDATE ... WHERE disponível >= quantidade`: duas compras simultâneas nunca passam do saldo.
- Marketplaces recebem o saldo com margem de segurança. Venda sem estoque gera alerta ao lojista.

### Conciliação

- **Pagamentos:** transações do gateway contra pedidos (pago lá e não aqui, ou o contrário; estornos; chargebacks). Pix pendente a cada poucos minutos, o restante diariamente.
- **Fiscal:** pedido pago sem nota autorizada, notas rejeitadas, buracos de numeração.
- **Frete:** etiquetas pendentes e rastreios parados. **Marketplaces:** pedidos e estoque.
- Relatório de divergências por loja, com reprocessamento automático quando seguro.

### Filas, dados e operação

- Prioridade para pagamento e nota antes de imagens e sincronizações. Limites por loja. Repetição com espera crescente, disjuntor para terceiros fora do ar e painel de saúde das integrações.
- Logs, webhooks e eventos **particionados por data** com retenção definida. Migrações em duas etapas, feature flags e implantação gradual.
- Observabilidade desde o início (OpenTelemetry, Sentry), alertas (inclusive de gasto) e roteiro de incidentes.
- Backups com restauração a qualquer ponto no tempo **testada de verdade**. Metas de recuperação definidas (por exemplo, perder no máximo 5 minutos de dados e voltar em poucas horas).
- Teste de carga antes de datas de pico e congelamento de deploys nelas.

---

## 10. Infraestrutura, deploy e ambientes

### Estágios de infraestrutura **[Recomendado]**

| Estágio | Configuração | Custo estimado |
|---|---|---|
| **0. Pilotos (5 lojas)** | Cloudflare (painéis estáticos, CDN, R2) + uma VM com Docker Compose (loja, API, worker, Redis) atrás da Cloudflare, sem balanceador + Postgres gerenciado pequeno com backup. Busca pelo Postgres. | cerca de US$ 110 a 150 por mês |
| **1. Lançamento comercial (50 lojas)** | API e worker em 2 ou mais réplicas, loja em serviço próprio, Postgres com alta disponibilidade, Redis de cache separado do de filas, backup restaurado em teste. | a recalcular |
| **2. Crescimento (100 a 200)** | Typesense, réplica de leitura, serviço público da API separado do painel, teste de carga. | a recalcular |
| **3. Escala (500 a 1.000)** | Tabelas particionadas, filas por prioridade, WAHA distribuído, banco isolado para clientes grandes, avaliar a loja nos Workers. | a recalcular |

- **Riscos aceitos no estágio 0:** ponto único de falha na VM e janela de indisponibilidade em manutenção. O outbox impede a perda de eventos. Antes de vender, passar ao estágio 1.
- As mesmas imagens Docker rodam em todos os estágios, então mudar de estágio é trocar onde elas rodam.
- Para os pilotos, usar **conta paga** na nuvem (planos gratuitos podem encerrar a conta) e se candidatar a programas de créditos para startups. Evitar NAT Gateway e balanceador pago.
- **Nuvem [Pendente]:** AWS (mais serviços e profissionais) ou GCP (operação mais simples com Cloud Run). Custo e capacidade são parecidos; decidir pelo que o time domina e pelos créditos disponíveis. Não misturar nuvens.
- O Redis do Upstash pode servir em desenvolvimento (gratuito) e, no plano fixo, nos pilotos, se a latência for medida. Depois, Redis gerenciado na mesma nuvem da API.

### Deploy (imagens Docker)

- Um `Dockerfile` por aplicação com servidor (API, worker usa a imagem da API com outro comando, loja), em várias etapas, usuário sem privilégios e contexto de build na raiz do monorepo. `turbo prune` e o modo `standalone` do Next.js reduzem o tamanho.
- Imagens etiquetadas com o **hash do commit**, nunca só `latest`. Variáveis públicas do Next.js são fixadas no build: usar configuração em tempo de execução para a mesma imagem servir homologação e produção.
- **Pipeline (GitHub Actions):** lint e testes só do que mudou; build das imagens afetadas e envio ao registro da nuvem; deploy automático em homologação; produção com aprovação manual; rollback é publicar de novo a etiqueta anterior. Painéis estáticos vão para a Cloudflare no mesmo pipeline.
- **Ordem do deploy:** migração do banco (compatível com a versão antiga e a nova), depois API e workers, depois os front-ends. Contratos compatíveis (campo novo opcional primeiro).
- Segredos no cofre da nuvem, nunca na imagem. Health checks e atualização gradual.

### Prontidão para separar os serviços **[Decidido]**

Separar em servidores diferentes deve significar **trocar onde as mesmas imagens rodam**, sem reescrever código. Só quatro serviços entram nessa separação: **loja, API, worker e Redis**. O banco já é gerenciado e os painéis (lojista e Master) são estáticos e nunca precisam de VM.

**Regras de projeto, válidas desde a Etapa 0**

1. **Endereços finais desde o primeiro dia** (`api.`, `painel.`, `master.` e o subdomínio das lojas), com um proxy na frente (Caddy, Traefik ou túnel da Cloudflare) roteando por endereço. Mover um serviço vira trocar o destino do proxy, e CORS e cookies já nascem corretos.
2. **Aplicações sem estado:** sessões, cache e contadores de limite de requisições no Redis (não na memória), arquivos no R2 (não no disco), logs na saída padrão.
3. **Configuração por variáveis de ambiente:** nada de `localhost` fixo. Cada serviço encontra os outros por URL configurável.
4. **Tarefas agendadas só no worker**, com trava (lock), para não rodarem em duplicidade quando houver várias réplicas.
5. **Migrações do banco como etapa separada do deploy**, nunca ao subir a aplicação.
6. **Conexões do banco:** pooler e tamanho do pool dimensionados para N réplicas, para não esgotar as conexões.
7. **Worker é a mesma imagem da API com outro comando**, então escala à parte.
8. **Health checks** (vivo e pronto) e **encerramento gracioso** em cada serviço.
9. **Comunicação entre serviços só por URL**, nunca por arquivo ou memória compartilhada. A loja mantém o cache de página fora do processo e não depende de disco local.
10. **Validação:** rodar a suíte de testes com 2 réplicas da API e 2 do worker no Compose (`--scale`). Nada pode quebrar.

**Procedimento da separação (sem queda, serviço por serviço)**

1. Criar a nova infraestrutura (como código) e subir as mesmas imagens.
2. Redirecionar o tráfego aos poucos pela Cloudflare (por exemplo 5%, depois 100%) e observar.
3. Desligar o serviço antigo na VM.

**Ordem sugerida:** (1) worker, que isola o uso de CPU de imagens e filas; (2) API em 2 ou mais réplicas; (3) loja em serviço próprio; (4) Redis gerenciado, com cache e filas separados; (5) banco com alta disponibilidade e réplica de leitura.

**Custos da mudança:** *infraestrutura* (mais instâncias, banco em alta disponibilidade e balanceador, que cresce junto com a receita); *tempo da equipe* (estimativa de poucos dias de 1 ou 2 pessoas por serviço, mais teste de carga, desde que as regras acima sejam seguidas; sem elas vira refatoração); *operação* (mais monitoramento e mais peças para acompanhar).

### Desenvolvimento e testes

- `docker compose` só com **Postgres, Redis e Typesense**, em versões iguais às de produção (Redis com `noeviction`). A API e o front rodam na máquina, com recarga automática.
- Extras: MinIO (imita o R2) e Mailpit (captura e-mails). Túnel para receber webhooks. Script de carga com 2 ou 3 lojas de exemplo.
- **Testes:** (1) unitários; (2) integração com Testcontainers (Postgres, Redis e Typesense reais), incluindo isolamento entre lojas; (3) ponta a ponta com Playwright (pedido, pagamento, nota, etiqueta); (4) terceiros: ambientes de teste quando existirem e servidores falsos quando não. Tudo roda no CI antes de gerar as imagens.

---

## 11. Revisão: gargalos e lacunas

### Gargalos prováveis (por prioridade)

1. **Leitura da vitrine passando pela API e pelo Postgres.** Cache na Cloudflare e no Redis e, no estágio 2, serviço público da API separado.
2. **Renderização da loja:** cache do HTML por loja, limpo quando o lojista publica.
3. **Banco único:** pooler de conexões, índices por loja e, depois, réplica de leitura.
4. **Workers:** separar imagens (CPU pesada) de pagamento e nota.
5. **Rajadas de webhooks e marketplaces:** responder rápido, enfileirar e limitar por provedor.
6. **Redis único** para cache e fila: separar antes do lançamento comercial.
7. **Ponto único (VM e região):** alta disponibilidade e plano de recuperação antes de vender.
8. **Picos sazonais coincidentes** (Black Friday, Dia das Mães): teste de carga e prioridade de filas.

### Lacunas a cobrir

**Antes do MVP:** autenticação e permissões (provedor, sessão, 2FA, recuperação, conta do comprador ou compra sem cadastro); especificação dos módulos de pedidos, clientes, endereços e cupons (no formato de `produtos.md`); e-mail transacional; segurança de borda (WAF, limite de requisições, bots no checkout); backup e recuperação com roteiro de incidente; LGPD na prática (exportar e excluir dados, consentimento, termos e contrato).

**Depois:** SEO da loja (sitemap por loja, dados estruturados), alertas de custo e saúde, central de ajuda e onboarding, importação de outras plataformas, métricas do negócio.

---

## 12. Riscos principais

| Risco | Gravidade | Mitigação |
|---|---|---|
| Vazamento de dados entre lojas | Alta | RLS, papel sem bypass, contexto por transação, testes automáticos |
| Eventos perdidos (nota, WhatsApp, pixel) | Alta | Outbox, idempotência, conciliação |
| Venda sem estoque | Alta | Reserva atômica e margem nos canais |
| Roubo de cartão por código do lojista | Alta | Sem código livre no checkout, CSP, campos hospedados |
| Segredos concentrados | Alta | KMS, 2FA, auditoria, teste de invasão |
| Escopo maior que o time | Alta | MVP enxuto e integrações escalonadas |
| Custo de servidor sem receita inicial | Alta | Estágio 0 enxuto, painéis estáticos, créditos de nuvem |
| Pontos únicos nos pilotos | Média | Aceitos no estágio 0; alta disponibilidade antes do comercial |
| Picos coincidentes | Média | Filas por prioridade, limites por loja, teste de carga |
| WAHA: sessões com estado, peso e risco de banimento | Média | Opcional, termo de aceite, e-mail de reserva, várias instâncias |
| Terceiros que mudam ou caem | Média | Timeouts, retry, disjuntor, painel de saúde |
| Cache da loja desatualizado | Média | Invalidação por loja e produto |
| Tomada de domínio de terceiros | Média | Ativar só após comprovar a posse |
| Abuso de testes grátis e cadastros falsos | Média | Turnstile, e-mail confirmado, limites por IP e por CPF ou CNPJ |
| Crescimento de logs e eventos | Baixa | Partição por data e retenção |
| LGPD | Média | Contratos, consentimento, minimização de dados |
| Margem apertada (mensalidade baixa) | Média | Limites dos planos amarrados ao custo por loja |

---

## 13. Roadmap

### Fase 1: MVP
- Núcleo multi-tenant, painéis Master (com acesso assistido) e do lojista.
- Catálogo com variações (grade de tamanho e cor), imagens no R2.
- Loja com carrinho, checkout rápido (Pix e cartão) e tema básico (logo, cores, cabeçalho, rodapé, banners), com subdomínio por loja.
- Um ou dois gateways (Mercado Pago e Asaas), Melhor Envio, uma API fiscal (NF-e).
- Pixel da Meta e GA4 com consentimento LGPD. E-mail transacional. Monitoramento e logs de auditoria.
- Modelo de planos e limites preparado, ainda com plano único. Pilotos criados manualmente pelo Master (sem self-checkout).

### Fase 1B: lançamento comercial
- Site comercial, cadastro e contratação em self-checkout (seção 8.11).
- Módulo de assinaturas (Asaas), período de teste, régua de cobrança, planos e limites ativos.
- Criação automática da loja, onboarding guiado e termos de uso e contrato com aceite registrado.
- NFS-e da mensalidade (a definir com o contador).
- Infraestrutura do estágio 1 (alta disponibilidade, Redis separado, backup restaurado em teste).

### Fase 2: crescimento
- Refinamento de planos e limites. Domínio próprio.
- Carrinho abandonado, cupons, frete grátis progressivo e "avise-me".
- Construtor de página inicial, TikTok Ads, feeds de catálogo.
- Mais gateways (Pagar.me, InfinitePay) e fretes (SuperFrete, Frenet).
- WhatsApp (link wa.me e QR code), portal de trocas e devoluções, importação por planilha, migração assistida, relatórios e perfil do contador.
- Typesense e métricas do negócio no Master.

### Fase 3: premium e escala
- Marketplaces (Mercado Livre, depois Shopee e TikTok Shop) com envio em lote.
- CSS e HTML próprios, API oficial do WhatsApp, ERPs (Bling, Tiny/Olist, Omie), vários depósitos.
- Atacado (B2B), venda por vendedores com comissão.

### Fase 4: diferenciais
- Inteligência artificial (descrições, remoção de fundo, assistente), app do lojista, modelos de tema, API aberta e programa de parceiros.
- Compartilhamento de tela com o cliente e NFC-e (ambos em stand-by).

### Trilha paralela
- Abrir já na Fase 1 as aprovações da Meta (WhatsApp), Shopee e TikTok Shop, que dependem de terceiros.

### Ideias de produto (para priorizar)
Checkout rápido com Pix e desconto, recuperação de carrinho por WhatsApp e e-mail, guia de medidas e recomendador de tamanho, portal de trocas com etiqueta reversa, coleções e pré-venda, avaliações com fotos, onboarding guiado (loja pronta em poucas horas), migração fácil de outras plataformas, suporte em português, velocidade e SEO como promessa comercial.

---

## 14. Decisões pendentes

1. AWS ou GCP (ambas em São Paulo).
2. Autenticação: Better Auth registrado em `docs/decisoes/0001-etapa-0.md`; falta decidir a conta do comprador.
3. Provedor fiscal e de frete, após propostas e testes de homologação.
4. Provedor de e-mail transacional.
5. Nomes e limites dos planos.
6. Módulo de produtos: valores do limite de imagens por plano (as demais perguntas estão decididas em `docs/modulos/produtos.md`).
7. Modelo de dados de pedidos, clientes, endereços e cupons.
8. LGPD, termos de uso e backup com metas de recuperação.
9. Parecer jurídico sobre WhatsApp não oficial e sobre a responsabilidade por chargeback.
10. Período de teste (quantos dias, com ou sem cartão), preços e desconto no plano anual.
11. Provedor de cobrança da plataforma (Asaas ou Stripe).
12. Emissão da NFS-e da mensalidade (município e contador).
13. Termos de uso e contrato com aceite registrado.

---

## 15. Desenvolvimento com Claude Code

- **`CLAUDE.md`** enxuto na raiz (stack, regras inegociáveis, contrato primeiro, comandos, instruções de compactação) e um por app com regras específicas.
- **Subagentes** em `.claude/agents/`: `postgres-especialista`, `frontend-nextjs`, `redis-filas`, `typesense-busca`, `devops-cicd`, `backend-nestjs`, `seguranca-revisor` (somente leitura), `qa-testes` e `integracoes`. Antes de agir, cada um lê só as seções deste documento relevantes à tarefa.
- **Skills** em `.claude/skills/`: `nova-tabela-multitenant`, `novo-adaptador-integracao`, `novo-modulo-nestjs`, `novo-evento-outbox`, `checklist-fiscal-nfe` e `novo-campo-ponta-a-ponta`.
- **Configuração:** `.claude/settings.json` bloqueando a leitura de pastas pesadas e de `.env`.
- **Economia de uso (plano Pro):** `/context` e `/usage` para medir, `/clear` entre tarefas, `/compact` com instrução, escolha de modelo e esforço antes de começar, servidores MCP desligados quando não usados, uma tarefa por sessão, testes só do que mudou e poucos subagentes.
- **Etapas, uma por sessão, sempre planejando antes (modo de planejamento):**
  - **Etapa 0:** esqueleto do monorepo (apps, pacotes, `infra/` com compose, CI básico).
  - **Etapa 1:** núcleo multi-tenant (lojas, usuários, papéis, RLS, testes de isolamento).
  - **Etapa 2:** autenticação e painéis (esqueleto), com acesso assistido.
  - **Etapa 3:** catálogo e imagens, a partir de `docs/modulos/produtos.md`.
  - **Etapa 4:** vitrine, checkout, pedidos, estoque com reserva e outbox.
  - **Etapa 5:** pagamentos, frete e fiscal.
  - **Etapa 6:** módulo de assinaturas e criação automática de lojas (antes do lançamento comercial). Em `docs/planos` e na decisão 0010, "etapa 6" é outra coisa: o e-mail transacional.
  - **Etapa 7:** site comercial, cadastro e onboarding.
- Cada etapa termina com testes passando (inclusive isolamento), `docs/` atualizado com as decisões e commit. Se algo contradisser a arquitetura, o Claude Code deve parar e perguntar.
