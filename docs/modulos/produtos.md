# Módulo de produtos (catálogo)

> Aprovado em 15/12/2026. As "Regras decididas" vêm de `docs/ARQUITETURA.md` (seção 8.1).

## Regras decididas
- Todo produto tem pelo menos uma variação. Sem tamanho ou cor, a variação é "Única".
- Carrinho, pedido, estoque e nota apontam sempre para uma variação (SKU).
- Preço, estoque, GTIN, peso e dimensões ficam na variação. O produto mostra "a partir de" o menor preço ativo.
- Dinheiro em centavos (inteiro), UUID e `tenant_id` em tudo.
- Estoque por saldo e movimentações imutáveis. Reserva no checkout com validade (seção 9).
- Exclusão lógica. Slug estável, com redirecionamento 301 ao mudar.
- Campos fiscais no produto: NCM, CEST, origem, unidade, CFOP padrão e CST/CSOSN padrão. Variações herdam do produto.
- Várias imagens por produto, opcionalmente ligadas a uma cor.
- Opções de variação (Tamanho, Cor) reaproveitáveis por loja. Geração em massa (matriz) e edição em massa de preço e estoque.
- Campos extras entram como colunas opcionais. Atributos de marketplace ficam em `atributos jsonb` até se provarem importantes.

## Modelo de dados
Todas as tabelas seguem a skill `nova-tabela-multitenant`.

| Tabela | Campos principais |
|---|---|
| `produtos` | nome, slug, descricao, marca, status (rascunho, ativo, arquivado), ncm, cest, origem, unidade, cfop_padrao, cst_csosn, atributos, busca_texto (gerada), excluido_em |
| `variacoes` | produto_id, sku, preco_centavos, preco_promocional_centavos, custo_centavos (opcional), gtin, peso_g, altura_mm, largura_mm, comprimento_mm, ativa, assinatura (valores ordenados), excluido_em |
| `opcoes` / `opcao_valores` | nome (Tamanho, Cor), valor, ordem |
| `variacao_valores` | variacao_id, opcao_valor_id |
| `categorias` / `produto_categorias` | nome, slug, categoria_pai_id |
| `imagens_produto` | produto_id, opcao_valor_id (cor, opcional), status (enviando, processando, pronta, falhou), tipo_original, tamanho_bytes, versao, larguras, ordem, texto alternativo, excluido_em. O caminho no R2 sai da loja, do produto, da imagem e da versão |
| `estoque_saldos` | variacao_id, disponivel, reservado |
| `estoque_movimentacoes` | variacao_id, tipo, quantidade, saldo_apos, origem, motivo, referencia_id, ator, criado_em (só inserção, particionada por mês) |
| `slug_redirecionamentos` | slug_antigo, produto_id |

Unicidade por loja: `(tenant_id, slug)`, `(tenant_id, sku)` e uma combinação de valores por produto. Chaves estrangeiras compostas com `tenant_id`. Decisões de implementação em `docs/decisoes/0004-catalogo.md`.

## Rotas
Contratos em `packages/contratos/src/catalogo`. Permissões: `catalogo.ler` (todos os papéis), `catalogo.editar` e `estoque.ajustar` (dono, gerente e operador).

| Rota | Uso |
|---|---|
| `GET/POST /painel/produtos` | Listar (`q`, `status`, `categoriaId`, `pagina`) e criar |
| `GET/PATCH /painel/produtos/:id`, `POST /painel/produtos/:id/arquivar` | Ver, editar e arquivar |
| `POST /painel/produtos/:id/variacoes/matriz` | Gerar as combinações que faltam |
| `PATCH /painel/variacoes/:id`, `PATCH /painel/produtos/variacoes/massa` | Editar variação e edição em massa (saldo exige `estoque.ajustar`) |
| `/painel/opcoes`, `/painel/opcoes/:id/valores/:valorId`, `/painel/categorias` | CRUD |
| `GET /painel/produtos/:id/estoque`, `PUT /painel/estoque/:variacaoId`, `GET /painel/estoque/:variacaoId/movimentacoes` | Saldos, ajuste por saldo absoluto (com `disponivelEsperado`, 409 se mudou) e histórico |
| `POST /painel/produtos/:id/imagens/envio`, `POST /painel/imagens/:id/substituir`, `POST /painel/imagens/:id/confirmar`, `PATCH` e `DELETE /painel/imagens/:id` | Imagens |

Loja (rotas públicas, quando houver a resolução Host → loja): listar e ver produtos ativos, por categoria. O serviço de leitura (`buscarAtivoPorSlug`, com redirecionamento do slug antigo) e o contrato já existem.

### Fluxo das imagens
1. O painel pede o envio com tipo (JPEG, PNG ou WebP) e tamanho (até 15 MB). A API devolve um PUT assinado de 5 minutos, com tipo e tamanho na assinatura.
2. O navegador envia o arquivo direto ao R2 (MinIO no desenvolvimento) e confirma. A API confere o objeto real e põe o job na fila.
3. O worker confere os bytes do arquivo, limita pixels e dimensões e grava WebP de 320, 800 e 1600 px (sem metadados), com cache de um ano. Trocar o arquivo cria uma versão nova (novo nome, cache novo).
4. Envio não confirmado em 1 hora é descartado.

## Eventos
`produto.criado`, `produto.atualizado`, `produto.arquivado`, `estoque.alterado`, pelo outbox (cache, busca e feeds).

## Critérios de aceite
- Produto sem opções é salvo com a variação "Única".
- Publicar variação sem peso ou dimensões é recusado.
- Produto sem NCM é publicado, com aviso no painel, e a nota não é enviada até completar.
- O custo não aparece em nenhuma resposta da loja.
- Duas reservas simultâneas nunca passam do saldo.
- Mudar o slug mantém o endereço antigo com 301.
- A loja A não acessa produto, imagem ou estoque da loja B.

## Decisões (15/12/2026)
- **Campos fiscais** (NCM, origem, unidade): não bloqueiam salvar nem publicar; são exigidos antes de emitir a nota. O painel avisa o que falta. CEST só quando aplicável.
- **Peso e dimensões** da variação: obrigatórios para publicar (a cotação de frete depende deles).
- **Custo:** opcional por variação, nunca exposto na loja.
- **Imagens por produto:** limite definido pelo plano (seção 8.10); valores a definir com os planos. Até lá, `LIMITE_IMAGENS_PRODUTO` (padrão 20).
- **CFOP e CST/CSOSN** (15/12/2026): só um padrão opcional no produto, herdado pelas variações. A regra por operação, UF e regime fica para o módulo fiscal (dúvida registrada na decisão 0004).
