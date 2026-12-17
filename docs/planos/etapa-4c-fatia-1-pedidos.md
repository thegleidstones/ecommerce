# Etapa 4c, fatia 1: Pedidos no painel (lista e detalhe, só leitura)

## Contexto
A 4b fechou em 17/12/2026 (checkout, pedidos, Pix falso, expiração). A próxima etapa é a 4c, com as telas do painel. Ela fica dividida em 4 fatias:
1. **Pedidos** (esta fatia).
2. Envio e processamento de `imagens_loja` (logo e banners).
3. Histórico do tema e "voltar à anterior".
4. Tela Aparência com pré-visualização no cliente (`cssDoTema`).

Hoje o lojista não tem como ver os pedidos da loja, porque o módulo `pedidos` não tem controller. A fatia fica autocontida: contrato, permissão, rotas GET e duas telas.

Decidido com o usuário em 17/12/2026:
- Pedidos vem primeiro.
- A permissão nova `pedidos.ler` vale para os **4 papéis**, porque o operador precisa do endereço para enviar.
- O CPF aparece **sempre mascarado** e não existe filtro por CPF.

## 0. Primeiro passo da implementação
Copiar este plano para `docs/planos/etapa-4c-fatia-1-pedidos.md` (padrão das fatias anteriores) e registrar a divisão da 4c em `docs/planos/etapa-4-loja-checkout.md`.

## 1. Contrato primeiro (`packages/contratos`)
- `src/acesso/acesso.ts`: acrescentar `pedidos.ler` a `permissoesLojista` e aos 4 papéis em `PERMISSOES_POR_PAPEL_LOJISTA`.
- Novo `src/pedidos/painel.ts`, exportado no índice:
  - `listarPedidosConsultaSchema` estende `paginacaoConsultaSchema` (`catalogo/comum.ts`) com:
    - `status?` (`statusPedidoSchema`)
    - `numero?` (inteiro positivo)
    - `de?` e `ate?` (datas ISO)
  - `pedidoResumoPainelSchema` traz:
    - `id`, `numero`, `status`, `metodoPagamento`
    - `totalCentavos` e `quantidadeItens`
    - `clienteNome`
    - `criadoEm` e `pagoEm`
  - A resposta da lista usa `listaPaginadaSchema(pedidoResumoPainelSchema)`.
  - `pedidoDetalhePainelSchema` traz:
    - o resumo, mais subtotal e frete
    - itens (reaproveitar `itemPedidoSchema`)
    - pagamentos: status, método, valor, `expiraEm` e `atualizadoEm`, **sem** `pix_copia_cola` nem `id_externo`
    - `cliente`: `{ nome, email, telefone, cpfMascarado }`
    - `enderecoEntrega` (reaproveitar `enderecoEntregaSchema`)
    - `expiraEm` e `encerradoEm`
  - Função `mascararCpf` (formato `***.456.789-**`) no contrato, com teste unitário. A API aplica a máscara, e o CPF completo nunca sai da API.

## 2. Banco
- Migração só de índice: `(tenant_id, status, created_at desc)` em `pedidos`, para o filtro por status. Seguir o padrão do `postgres-especialista` (`CREATE INDEX` comum, porque a tabela ainda é pequena).
- Nenhuma tabela nova, então a RLS e o isolamento já existem.

## 3. API (`apps/api/src/modules/pedidos-painel/`)
O controller fica num módulo próprio, `PedidosPainelModule`. O `PedidosModule` continua sem controller porque o worker o importa.
- `pedidos-painel.controller.ts`, no padrão de `catalogo/produtos.controller.ts`:
  - `@Controller('painel')`
  - `GET pedidos` e `GET pedidos/:id` (`ParseUUIDPipe`)
  - `@AcessoLojista('pedidos.ler')`, `Cache-Control: no-store` e `ValidacaoZod` na consulta
- `pedidos-painel.service.ts`:
  - SQL no padrão de `ProdutosService.listar`: `tenant_id` explícito além da RLS, `count(*) over ()` e `limit/offset`. A ordem é `created_at desc, numero desc`.
  - `quantidadeItens` vem de uma subconsulta em `pedido_itens`.
  - O detalhe lê o pedido, os itens e os pagamentos na mesma transação, com `tenant_id` em todas as consultas. Pedido de outra loja ou inexistente responde 404.
- Registrar o módulo no `AppModule`, não no módulo do worker.
- Pendência da 0006 resolvida aqui: remover `PedidosService.buscar`, que filtra só por id e não tem chamador.
- Logs: não registrar nada do cliente. O `redact` atual cobre `email` e `documento` só na raiz; isso fica como pendência separada, registrada.

## 4. Painel (`apps/painel`)
Antes de escrever, ler `node_modules/next/dist/docs/` como pede o `AGENTS.md`. A exportação é estática, sem rota dinâmica.
- `src/componentes/moldura.tsx`: item "Pedidos" em `ITENS_MENU`, visível com `pode('pedidos.ler')`.
- `src/app/(painel)/pedidos/page.tsx` com `lista-pedidos.tsx`:
  - filtros de status, número e período, guardados na query string
  - tabela ou cartões (`lista-cartoes`) com número, data, cliente, total e um selo de status
  - componente `Paginacao`
- `src/app/(painel)/pedidos/detalhe/page.tsx` com `detalhe-pedido.tsx`:
  - `?id=` lido com `useSearchParams` dentro de `Suspense`
  - blocos de itens, totais, pagamento, cliente (CPF mascarado) e endereço
  - 404 mostra "Pedido não encontrado"
- `src/lib/textos.ts`: rótulos de `STATUS_PEDIDO` e do método de pagamento. `src/lib/formatos.ts`: dinheiro e data já existentes.
- Chamadas por `api.requisitar(caminho, schema, { consulta })`, sem nenhum dado em `sessionStorage` ou `localStorage`.

## 5. Testes
- Contratos: `mascararCpf`, a nova permissão em todos os papéis e os schemas da consulta (datas e paginação).
- API e2e (`apps/api/test/pedidos/painel.e2e.spec.ts`):
  - lista paginada e cada filtro
  - detalhe com itens e pagamentos
  - CPF mascarado e nenhum `pix_copia_cola` nem `id_externo` na resposta
  - 401 sem sessão
  - 403 sem vínculo com a loja
  - os 4 papéis passam
- Isolamento (`test/isolamento/api.e2e.spec.ts`): o lojista da Aurora com `x-loja` da Aurora não vê pedidos da Brisa, nem na lista nem no detalhe (404).
- Painel (Vitest em `lib/`): rótulos e formatação novos, se houver lógica.

## 6. Fecho
- Decisão `docs/decisoes/0007-painel-4c.md`, aberta com esta fatia. Registrar a permissão, a máscara e o motivo de a leitura não ser auditada (mesmo padrão do catálogo; reavaliar com o jurídico). Também registrar como pendência a exportação e a busca por e-mail ou CPF.
- Atualizar `docs/planos/etapa-4-loja-checkout.md` (divisão da 4c) e a pendência `buscar` na 0006.
- Rodar o `seguranca-revisor` antes do commit (memória). Commit: "Painel (4c, fatia 1): pedidos, lista e detalhe".
- Skill `docker-parar-tudo` depois do commit.

## Verificação
1. Skill `docker-subir-etapa`: Postgres e Redis.
2. Rodar `pnpm turbo run lint typecheck test build --filter=...[origin/main]` e `pnpm format:check`.
3. Rodar `pnpm --filter @ecommerce/api test:e2e`, com `REDIS_URL`, os arquivos de pedidos novos e o isolamento.
4. Testar no navegador:
   - `db:seed`, depois um pedido pela loja (Pix simulado)
   - subir a API (3000) e o painel (3001) e entrar como Aurora
   - conferir a lista, os filtros, a paginação e o detalhe, com o CPF mascarado
   - captura de tela como prova
