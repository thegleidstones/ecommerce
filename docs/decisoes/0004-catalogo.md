# 0004: Catálogo de produtos (Etapa 3)

Data: 16/12/2026. Situação: **Decidido**, com as pendências listadas no fim.

Produtos com variações (tamanho e cor), categorias, preços, estoque por saldo com movimentações imutáveis, campos fiscais, imagens processadas pelo worker e busca simples pelo Postgres. Fontes: `docs/modulos/produtos.md` e as seções 8.1, 8.4 (só o cadastro fiscal do produto), 8.8 e 9 da arquitetura. O plano passou pelo agente `seguranca-revisor` antes da fatia de banco; os pedidos estão incorporados abaixo.

## Decisões

| Tema | Decisão | Motivo |
|---|---|---|
| Integridade entre lojas | Toda tabela tem `UNIQUE (tenant_id, id)` e as chaves estrangeiras são compostas com `tenant_id`. | A checagem de chave estrangeira ignora o RLS: sem isso, a loja A ligaria uma linha sua a um id da loja B. |
| Exclusão | Produtos, variações e imagens só têm exclusão lógica (`excluido_em`); o papel `app` não tem DELETE nelas. Movimentações de estoque: só SELECT e INSERT. | Pedidos e notas apontam para a variação; o histórico do estoque não pode ser reescrito. |
| Saldo | Saldo só muda pelo `EstoqueService` (regra de lint). Ajuste por saldo absoluto, com `SELECT ... FOR UPDATE`, `disponivelEsperado` (409 se mudou) e movimentação só quando a diferença não é zero. Reserva com um único `UPDATE ... WHERE disponivel >= q`. Travas em ordem de id na edição em massa. | Repetir o ajuste é idempotente; duas reservas simultâneas nunca passam do saldo; sem impasse entre edições em massa. |
| Partições | `estoque_movimentacoes` particionada por mês: 24 meses criados na migração mais a partição padrão, cada uma com RLS forçado e `REVOKE ALL`. | Volume cresce com os pedidos; a partição padrão evita falha se faltar o mês. |
| Busca | `pg_trgm`, `unaccent` e `btree_gin` no schema `extensoes` (USAGE só para `app`). `f_unaccent` IMMUTABLE e SECURITY INVOKER, com corpo totalmente qualificado. `busca_texto` gerada (nome, marca e começo da descrição) com índice GIN `(tenant_id, busca_texto gin_trgm_ops)`. O termo é escapado antes do LIKE; SKU exato também encontra. Typesense fica para a Fase 2. | Sem `search_path` sequestrável; `%` e `_` digitados não viram curinga. |
| Publicação | Status `ativo` exige uma variação ativa com preço, peso e dimensões (422 com a lista). Pendências fiscais não bloqueiam: vêm em `pendenciasFiscais`. | Frete depende das medidas; a nota só é exigida na emissão. |
| CFOP e CST/CSOSN | Só um padrão opcional no produto (`cfop_padrao`, `cst_csosn`), herdado pelas variações. O formato é validado; a regra não. | Decisão do usuário (15/12/2026). Ver dúvida abaixo. |
| Slug | Gerado do nome com sufixo numérico. Ao mudar, o antigo vai para `slug_redirecionamentos` (301 na vitrine). | Endereço estável para busca e anúncios. |
| Respostas da loja | Schemas da loja derivados com `.pick` (lista do que pode sair), nunca `.omit`. Teste confere que o custo não aparece. | Campo novo no painel não vaza para a vitrine por esquecimento. |
| Eventos | `produto.criado`, `produto.atualizado:<id>:<updated_at>`, `produto.arquivado` e `estoque.alterado:<movimentação>` no outbox, na mesma transação, só com ids. | O publicador do outbox (pendência da 0002) entrega depois. |
| Envio de imagens | PUT assinado de 5 minutos, com `Content-Type` e `Content-Length` na assinatura. A confirmação confere o objeto real (HEAD, fora da transação, com timeout no cliente S3); tamanho ou tipo diferente apaga o arquivo e marca `falhou`. Limite por loja no Redis: 60 pedidos de envio e 120 confirmações por minuto e de imagens por produto (`LIMITE_IMAGENS_PRODUTO`, padrão 20). | O R2 não aceita POST de formulário com política; o navegador não manda arquivo maior que o assinado. |
| Processamento | Worker com sharp: confere os bytes mágicos (JPEG, PNG, WebP; SVG e outros recusados), `limitInputPixels` 40 MP, lado até 10.000 px, `failOn: 'error'`, uma página, 20 s no máximo por etapa, sem cache e um job por vez em cada processo. Gera WebP de 320, 800 e 1600 px sem metadados (EXIF e GPS não passam), com `Cache-Control: immutable`. Arquivo inválido falha sem novas tentativas. | Proteção contra bombas de descompressão e arquivos poliglotas; privacidade de quem fotografa. |
| Caminhos | `originais/lojas/{loja}/produtos/{produto}/{imagem}-v{n}` (privado) e `publico/lojas/.../{imagem}-v{n}-{largura}.webp`. Montados só a partir da linha lida sob RLS, com UUIDs validados. Trocar o arquivo incrementa a versão. | O caminho sempre carrega a loja; versão nova dispensa purga do CDN. |
| Jobs de imagem | Fila BullMQ `imagens` com conexão própria. Jobs `processar`, `expirar` (1 h depois do pedido de envio) e `apagar` (na hora e de novo depois do prazo da URL de envio, para o PUT feito após a exclusão), com `jobId` `{tipo}_{loja}_{imagem}_v{versão}` e enfileirados só depois do COMMIT. Rodam com `executarJobDaLoja`. | Confirmar duas vezes não duplica; nenhum job enxerga outra loja. |
| Sem varredura entre lojas | O descarte de envios não confirmados é um job atrasado por imagem, e não uma varredura periódica. | Uma varredura precisaria de um papel que enxerga todas as lojas. |
| Armazenamento local | MinIO da Chainguard (`cgr.dev/chainguard/minio` e `minio-client`, fixados pelo digest), console desligado. O `minio-init` cria o bucket, a leitura anônima só de `s3:GetObject` em `publico/*` (sem `ListBucket`) e um usuário próprio da API restrito a Get/Put/Delete em `originais/*` e `publico/*`. Caddy publica em `armazenamento.localhost`. | O MinIO deixou de publicar imagens no Docker Hub e no quay.io; a API nunca usa a credencial root. |
| Segredos | `ARMAZENAMENTO_CHAVE_*` e os cabeçalhos assinados no `redact` do log; erros do SDK viram `ErroArmazenamento` sem detalhes. | A URL assinada é um segredo de curta duração. |
| Painel | Componentes locais em `apps/painel/src/componentes`. | `packages/ui` nasce quando houver o segundo consumidor (a loja). |

## Exceções registradas às regras do CLAUDE.md

- **Chaves das filas sem a loja.** O prefixo das chaves do BullMQ (`FILAS_PREFIXO`) é global. A loja vai nos dados de cada job, validada por `dadosJobImagemSchema` e aplicada por `executarJobDaLoja`, e no `jobId`.
- **Chamada a terceiros fora da fila.** A assinatura do envio e o HEAD da confirmação rodam na requisição: são operações locais ou de leitura, idempotentes, e o estado real é conferido no provedor.

## Dúvidas para o contador e o jurídico

- **CFOP e CST/CSOSN por operação.** O padrão no produto cobre a venda interna simples. Venda interestadual, devolução, troca e regime (Simples ou normal) mudam o CFOP e o CST. Validar com o contador antes do módulo fiscal.
- **IBS e CBS (reforma tributária).** Campos novos ainda não incluídos; confirmar prazos e quais dados do produto passam a ser exigidos (seção 8.4).
- **Retenção dos originais.** Os originais guardam o EXIF (inclusive GPS) do lojista. Definir prazo de retenção ou remoção dos metadados também no original (LGPD).

## Pendências

- **Partições futuras** das movimentações: criar os meses seguintes antes de 12/2028 (tarefa agendada no worker, com lock).
- **Limite de imagens pelo plano** (seção 8.10): hoje é a variável `LIMITE_IMAGENS_PRODUTO`.
- **Custo para `somente_leitura`**: hoje o papel vê o custo no painel. Decidir se esconde.
- **Purga do CDN**: com nomes versionados não é necessária para trocas; apagar imagem deixa a cópia no cache até expirar. Avaliar purga ao apagar.
- **Dicionário do unaccent**: o padrão cobre o português; revisar se surgirem lojas com outros idiomas.
- **R2 em produção**: bucket com acesso público só pelo domínio de imagens, CORS só com a origem do painel, chave da API com permissão de objeto (sem administração do bucket), e a regra de ciclo de vida para os originais.
- **Desempenho**: conferir com `EXPLAIN` a listagem, a busca e os saldos com volume real.
- ~~**Rotas públicas da vitrine**~~: feitas na fatia 2 da 4a, sobre a resolução Host → loja (decisão 0005).

## Revisão de segurança da implementação (16/12/2026)

O `seguranca-revisor` não encontrou achados de gravidade alta.

**Corrigido:**
- Imagem apagada deixava arquivos: PUT depois do DELETE, ou exclusão durante o processamento. Agora há a limpeza final atrasada, o `expirar` trata a linha excluída e o `processar` apaga o que gravou se a linha mudou.
- HEAD do armazenamento dentro da transação e sem timeout.
- Portas do compose publicadas em todas as interfaces: agora só em `127.0.0.1`.
- Concorrência do worker 1 e timeout do sharp.
- `expirar` apagava o original de uma confirmação simultânea.
- Erros do download sem saneamento; arquivo grande demais virou falha definitiva.
- Falha ao enfileirar o `expirar` marca a imagem como `falhou` (não fica "enviando" para sempre).
- `UNIQUE (tenant_id, id)` em `imagens_produto` e `slug_redirecionamentos` (migração 0009).
- PATCH com corpo vazio dava 500.

**Pendente:**
- Mais de 10 trocas sem confirmação deixam versões antigas sem limpeza (limitar versões pendentes ou guardar a última limpa).
- Auditoria só no arquivamento: auditar preço, promoção, status e exclusões com valor anterior e novo.
- Corrida entre duas edições de categoria pode criar ciclo (trava por loja na mudança de pai).
- HEAD de objeto inexistente sem `ListBucket` pode responder 403 no S3/R2: conferir no R2 e tratar.
- A URL assinada não está no `redact` (o campo `url` esconderia `req.url`): não registrar a resposta do envio.

## Atualizar um banco local

`db:migrate` (até a 0009) e `db:seed` (a semente agora traz o catálogo de exemplo: 3 produtos na Aurora e 2 na Brisa). Para imagens, `docker compose up -d minio minio-init` em `infra/` e as variáveis `ARMAZENAMENTO_*` de `apps/api/.env.example`.
