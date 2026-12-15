# Módulo de produtos (catálogo)

> Aprovado em 15/12/2026. As "Regras decididas" vêm de `docs/ARQUITETURA.md` (seção 8.1).

## Regras decididas
- Todo produto tem pelo menos uma variação. Sem tamanho ou cor, a variação é "Única".
- Carrinho, pedido, estoque e nota apontam sempre para uma variação (SKU).
- Preço, estoque, GTIN, peso e dimensões ficam na variação. O produto mostra "a partir de" o menor preço ativo.
- Dinheiro em centavos (inteiro), UUID e `tenant_id` em tudo.
- Estoque por saldo e movimentações imutáveis. Reserva no checkout com validade (seção 9).
- Exclusão lógica. Slug estável, com redirecionamento 301 ao mudar.
- Campos fiscais no produto: NCM, CEST, origem, unidade. Variações herdam do produto.
- Várias imagens por produto, opcionalmente ligadas a uma cor.
- Opções de variação (Tamanho, Cor) reaproveitáveis por loja. Geração em massa (matriz) e edição em massa de preço e estoque.
- Campos extras entram como colunas opcionais. Atributos de marketplace ficam em `atributos jsonb` até se provarem importantes.

## Modelo de dados
Todas as tabelas seguem a skill `nova-tabela-multitenant`.

| Tabela | Campos principais |
|---|---|
| `produtos` | nome, slug, descricao, marca, status (rascunho, ativo, arquivado), ncm, cest, origem, unidade, atributos, excluido_em |
| `variacoes` | produto_id, sku, preco_centavos, preco_promocional_centavos, custo_centavos (opcional), gtin, peso_g, altura_mm, largura_mm, comprimento_mm, ativa, excluido_em |
| `opcoes` / `opcao_valores` | nome (Tamanho, Cor), valor, ordem |
| `variacao_valores` | variacao_id, opcao_valor_id |
| `categorias` / `produto_categorias` | nome, slug, categoria_pai_id |
| `imagens_produto` | produto_id, opcao_valor_id (cor, opcional), caminho no R2, ordem, texto alternativo |
| `estoque_saldos` | variacao_id, disponivel, reservado |
| `estoque_movimentacoes` | variacao_id, tipo, quantidade, origem, criado_em (só inserção, particionada por data) |
| `slug_redirecionamentos` | slug_antigo, produto_id |

Unicidade por loja: `(tenant_id, slug)` e `(tenant_id, sku)`.

## Rotas
- Painel: criar, listar, ver, editar, arquivar; gerar matriz de variações; editar preço e estoque em massa; enviar imagens por URL assinada.
- Loja: listar e ver produtos ativos, por categoria.
- Contratos em `packages/contratos`.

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
- **Imagens por produto:** limite definido pelo plano (seção 8.10); valores a definir com os planos.
