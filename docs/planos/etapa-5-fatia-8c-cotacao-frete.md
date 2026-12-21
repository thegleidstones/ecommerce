# Etapa 5, fatia 8c: cotação real e escolha do frete no checkout

## Contexto
As fatias 8a e 8b deixaram o Melhor Envio conectável pelo painel, mas a ativação responde 409 `cotacao_indisponivel` (`cotacaoDisponivel = false` em `fabrica-frete-melhor-envio.ts`), e `ProvedorFreteMelhorEnvio.cotar` só rejeita. Por isso nenhuma loja real tem frete, e a produção não abre. A 8c entrega a cotação real, a escolha da transportadora pelo comprador e a contingência, e então libera a ativação. Base: `docs/planos/etapa-5-frete-melhor-envio.md` (seção 8c) e a decisão `0009-frete.md`.

**Decidido com o usuário em 21/12/2026 (além do plano geral):**
- **Valor declarado (seguro)** = preço efetivo do item, relido do banco (`insurance_value` por unidade).
- **Novo campo "dias para postar"** (0 a 30) nos dados de envio, somado ao prazo de **toda** opção (Melhor Envio, contingência e falso).
- **Serviços:** todos os que o Melhor Envio devolve sem `error`, ordenados por preço (empate: menor prazo). Filtrar fica para depois.

Formato da cotação conferido no Context7 (docs.melhorenvio.com.br, 21/12/2026): `POST /api/v2/me/shipment/calculate` com `from`, `to` e `products[]` (`id`, `width`/`height`/`length` em cm, `weight` em kg, `insurance_value` unitário, `quantity`). A resposta é uma lista com `id`, `name`, `custom_price` (texto, ex. `"37.79"`), `custom_delivery_time`, `packages[]` (`dimensions`, `weight`, `insurance_value`, `products[{id, quantity}]`), `company{id,name}` e `error` quando o serviço não atende.

## Contrato (`packages/contratos`)
- `pedidos/checkout.ts`:
  - `opcaoFreteSchema` ganha `transportadora: string | null`; `id` passa a ter `max(64)`. A opção de contingência tem `id: 'contingencia'`.
  - `cotacaoFreteRespostaSchema`: `opcoes` pode vir **vazia** (o CEP não é atendido).
  - `checkoutEntradaSchema` ganha `opcaoFreteId` opcional (`string().min(1).max(64)`). Sem ele vale a mais barata. O valor nunca vem do cliente.
  - `checkoutConflitoSchema` ganha `frete_alterado` (a opção escolhida sumiu) e `sem_entrega` (nenhuma transportadora atende o CEP).
  - 503 `frete_indisponivel`: mesmo `motivo`, status diferente (409 = loja sem frete ativo; 503 = provedor fora do ar e sem contingência).
- `frete/frete.ts`: `freteLojaSchema` e a resposta ganham `postagemDias` (`int 0..30`), obrigatório. O painel sai na mesma fatia.
- Testes em `frete.spec.ts` e no spec do checkout.

## Banco: migração `0026_frete_cotacao` (skill `nova-tabela-multitenant` para conferir grants e RLS)
- `frete_loja.postagem_dias int not null default 0`, com CHECK `0..30`. A 0025 dá UPDATE por coluna: **conceder UPDATE na coluna nova** ao papel app.
- `pedidos.frete jsonb null`: a foto do frete escolhido (`provedor`, `servicoId`, `nome`, `transportadora`, `prazoDias`, `contingencia`, `volumes[]` com medidas, peso e produtos). Nula nos pedidos antigos e nos do falso pode vir preenchida. Tipo Zod interno na API (`freteDoPedidoSchema`, em `modules/frete/`), não no contrato: ninguém lê antes da 8d. Conferir se `pedidos` tem grant de INSERT por coluna e incluí-la.
- Schema Drizzle em `infra/banco/schema/frete.ts` e `pedidos.ts`; `db:generate`.

## API

### Provedor (`modules/frete/provedor-frete.ts`)
`cotar(pedido: PedidoCotacao): Promise<OpcaoCotada[]>`, podendo devolver lista vazia.
- `PedidoCotacao = { origemCep: string | null, destinoCep, itens: { variacaoId, quantidade, pesoG, alturaMm, larguraMm, comprimentoMm, precoUnitarioCentavos }[] }`.
- `OpcaoCotada = OpcaoFrete & { volumes: VolumeFrete[] }` (os volumes ficam só na API, para a foto do pedido).
- Falha: `ErroProvedorFrete`, como hoje.

### Melhor Envio (`melhor-envio/provedor-frete-melhor-envio.ts`)
- Monta `products`: `id` = variacaoId; mm → cm arredondando **para cima**; g → kg (`pesoG / 1000`); `insurance_value` = centavos / 100; `quantity`.
- Lê a resposta com Zod tolerante: ignora itens com `error`; `custom_price` aceita texto `^\d+(\.\d{1,2})?$` ou número (dúvida do sandbox), convertido para centavos sem float (parse da string); `custom_delivery_time` inteiro ≥ 0. Item fora do formato sai da lista, com aviso no log (só o caminho dos campos).
- `id` da opção = `String(service.id)`; `nome` = `name`; `transportadora` = `company.name`.
- Remove o `cotar` que rejeitava. `FabricaFreteMelhorEnvio.cotacaoDisponivel = true`: isso libera a ativação (a ordem do `ativar` da 8b continua; o motivo `cotacao_indisponivel` fica no contrato, sem uso).
- `frete-fixo-falso.ts` adapta à assinatura nova: uma opção `fixo`, sem volumes.

### Serviço novo `modules/frete/cotacao-frete.service.ts`
Um ponto só, usado pela rota de cotação e pelo checkout:
1. Resolve o provedor (`ResolvedorProvedorFrete.daLoja`); sem ele, 409 `frete_indisponivel` (como hoje).
2. Lê numa transação curta, sob RLS: medidas e preço das variações (método novo `CarrinhoService.itensParaFrete(tx, linhas)`, reaproveitando `consultarVariacoes` com as colunas de medida) e `frete_loja` (CEP de origem, contingência, `postagemDias`) via `DadosEnvioService`.
3. Variação sem peso ou medida (só por edição depois de publicada) ou Melhor Envio sem remetente: tratado como **falha do provedor** (vai para a contingência), com aviso no log só com o id da variação. É problema da loja, não do comprador.
4. **Cache** no Redis, 10 min: `chaveRedisDaLoja(tenant, 'frete-cotacao', sha256(...))` de integração (id e provedor), origem, CEP de destino, `postagemDias` e itens ordenados (variação, quantidade, preço, medidas). Guarda o resultado com os volumes, validado de novo pelo schema na leitura. Cacheia sucesso, inclusive lista vazia; **nunca** a contingência.
5. **Disjuntor**: chave `chaveRedisDaLoja(tenant, 'frete-disjuntor')` por 30 s depois de erro repetível ou `credenciais_invalidas`. Aberto: não chama o provedor e segue para o passo 6.
6. Falha (ou disjuntor aberto): com contingência, uma opção `{ id: 'contingencia', nome: 'Entrega padrão', transportadora: null, prazo e valor da loja }`; sem ela, 503 `frete_indisponivel`.
7. Soma `postagemDias` ao prazo de toda opção e ordena por valor e prazo.
- A chamada ao provedor fica **fora** de transação.

### Rota e checkout (`modules/vitrine/checkout.service.ts`)
- `cotarFrete` passa a usar o serviço; a resposta tira os volumes.
- `criar()`: troca `frete.cotar(...)[0]` pela cotação do serviço com `entrada.endereco.cep` (normalmente sai do cache). Escolha: `opcaoFreteId` ou a primeira. Lista vazia: 409 `sem_entrega`; id ausente da lista: 409 `frete_alterado`. A conferência do total continua igual. Grava `freteCentavos` e a foto `frete` no pedido (`PedidosService.criar` ganha o campo).
- `freteDaLoja()` sai: o serviço faz a conferência. A recusa sem frete ativo continua antes dos tetos.
- Mensagens novas em `MENSAGENS` (`frete_alterado`, `sem_entrega`) e 503 com `ServiceUnavailableException` e o corpo `{ motivo: 'frete_indisponivel' }`.
- `opcaoFreteId` entra no `hashCorpo` sozinho (faz parte do `conteudo`).

### Painel (dados de envio)
- `DadosEnvioService` lê e grava `postagemDias` (auditoria `frete.dados_alterados` já leva só os nomes dos campos).

## Loja (`apps/loja`)
- `lib/cep-checkout.ts` ganha o cookie da escolha (`__Host-checkout-frete` / `checkout-frete`, HttpOnly, 1 h, só o id validado por `max(64)` e `^[A-Za-z0-9_-]+$`). Gravar um CEP novo **apaga** a escolha.
- `checkout/acoes.ts`: nova `escolherFreteAcao` (grava o cookie e volta ao `/checkout`); `finalizarCompraAcao` manda `opcaoFreteId` do cookie.
- `checkout/page.tsx`: entre o CEP e o formulário de compra, um formulário próprio com a lista em `radio` (nome, transportadora, prazo "até N dias úteis", valor) e o botão "Usar esta entrega". Funciona sem JS. Marcada: a do cookie, se estiver na lista; senão a primeira. O total vem dessa opção. Lista vazia: aviso "Não entregamos neste CEP." sem formulário de compra. 503: o aviso atual "Não foi possível calcular o frete agora".
- `lib/api-vitrine.ts` (`cotarFrete`): 503 vira `null`, como os outros esperados.
- `lib/checkout.ts`: avisos `frete_alterado` (nova chave, porque o corpo muda) e `sem_entrega`; `interpretarCheckout` trata os dois e o 503.
- Estilo só com classes do `globais.css` e componentes de `@ecommerce/ui`; mobile-first.

## Painel (`apps/painel`)
- `integracoes/dados-envio.tsx`: campo "Dias para postar" (0 a 30, padrão 0), com a explicação de que soma ao prazo mostrado ao comprador.
- `integracoes/integracoes.tsx`: o cartão do Melhor Envio deixa de explicar "ativação chega na 8c" e ganha o botão Ativar, como o falso.
- Specs de `lib/integracoes.ts` e do formulário.

## Testes
- **Servidor falso** (`test/apoio/melhor-envio-falso.ts`): `/calculate` com resposta configurável (vários serviços, um com `error`, preço em texto), modos timeout, 5xx, 429 e 401; conta chamadas e guarda os corpos recebidos.
- **Unidade**: conversão mm → cm e g → kg, preço em texto e número, descarte de itens com `error` ou fora do formato, ordenação, soma do `postagemDias`.
- **e2e** novo `test/frete/cotacao.e2e.spec.ts`, com uma linha por situação:
  - opções ordenadas; corpo enviado com origem, destino, cm, kg e seguro certos;
  - CEP sem atendimento → lista vazia, sem contingência; no checkout, 409 `sem_entrega`;
  - timeout, 5xx, 429 e 401 com contingência → opção `contingencia`; sem contingência → 503;
  - disjuntor: a segunda cotação em 30 s não chama o falso;
  - cache: a segunda cotação igual não chama; mudar quantidade, CEP ou `postagemDias` chama; **duas lojas com o mesmo carrinho e CEP não compartilham** (isolamento);
  - checkout: sem `opcaoFreteId` usa a mais barata; com uma válida, grava valor e foto; id adulterado → 409 `frete_alterado`; total errado → `total_alterado`;
  - ativar o Melhor Envio com teste `ok` e remetente → 200 (ajustar o teste da 8b que esperava `cotacao_indisponivel`).
- e2e existentes do checkout com o falso continuam (a assinatura muda só por dentro).
- Loja: `checkout.spec.ts` (novos motivos e 503) e o cookie da escolha. Contratos: specs.

## Verificação
1. Skill `docker-subir-etapa` (Postgres pelo Testcontainers, Redis; MinIO só se rodar e2e de imagens).
2. `pnpm --filter @ecommerce/api db:generate` e `db:migrate` local.
3. `pnpm turbo run lint typecheck test build --filter=...[origin/main]`, `pnpm format:check`, `pnpm --filter @ecommerce/api test:e2e` só nos arquivos de frete, checkout e integrações.
4. Navegador a 375 px: loja Aurora (falso) com CEP, escolha da opção sem JS e com JS, troca de CEP apagando a escolha, total certo; painel com "Dias para postar" e o botão Ativar do Melhor Envio.
5. Agente `seguranca-revisor` → correções → commit → skill `docker-parar-tudo`.

**Ordem de publicação:** API (com a migração antes) → loja e painel. A API antiga recusaria `opcaoFreteId` (`strictObject`), e o painel novo manda `postagemDias`.

**Documentação:** `docs/integracoes/melhor-envio.md` (cotação, cache, disjuntor, dúvidas), decisão `0009-frete.md` (seção 8c e as três decisões acima), plano geral da etapa 5 (8c feita, próxima 8d), `apps/loja/CLAUDE.md` (cookie da escolha) e este plano em `docs/planos/etapa-5-fatia-8c-cotacao-frete.md`.

## A conferir no sandbox (registrar no doc da integração)
- Se `custom_price` vem como texto ou número, e se o `id` do produto aceita UUID.
- Que erro vem para CEP inexistente (hoje cai na contingência como qualquer 4xx).

## Fora do escopo
Etiqueta (8d), rastreio (8e), filtro de serviços pelo lojista, frete grátis, cotação na página do produto e busca de endereço pelo CEP.

## Como executar (sessão nova, depois do `/clear`)
1. Copiar este plano para `docs/planos/etapa-5-fatia-8c-cotacao-frete.md`.
2. Implementar só a 8c, na ordem: contrato → migração → API e testes → loja → painel → docs.
