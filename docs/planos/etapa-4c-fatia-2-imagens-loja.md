# Etapa 4c, fatia 2: envio e processamento de `imagens_loja` (logo e banners)

## Contexto
A 4c tem 4 fatias (decisão 0007); a fatia 1 (pedidos) foi feita em 17/12/2026. A fatia 2 entrega o envio e o processamento das imagens da loja que o tema referencia (`logoImagemId`, `banners[].imagemId`). Hoje a tabela `imagens_loja` (migrações 0011 e 0012, RLS e grants já prontos), os caminhos públicos (`caminhoDerivadaLoja`, `versoesPublicasLoja`) e a leitura na vitrine (`tema.leitura.ts`) existem, mas nada cria nem processa essas imagens.

Decidido com o usuário (17/12/2026): **só API e testes** (a tela fica na fatia 4, Aparência); **excluir imagem usada pelo rascunho ou pelo tema publicado é bloqueado com 409** (o histórico não bloqueia; a fatia 3 trata).

Plano copiado para `docs/planos/etapa-4c-fatia-2-imagens-loja.md`. O que mudou na implementação está na decisão 0007 (seção "Fatia 2").

## Abordagem (espelha as imagens do produto, decisão 0004)

### Contrato (`packages/contratos`)
- Reaproveitar `solicitarEnvioImagemEntradaSchema` sem `opcaoValorId`/`textoAlternativo` → novo `solicitarEnvioImagemLojaEntradaSchema` (tipo e tamanho), `imagemLojaRespostaSchema` (id, status, versões públicas, criadoEm) e lista. `EnvioImagemResposta` é reaproveitada.
- Constante `LIMITE_IMAGENS_LOJA` (ex.: 20, logo + 5 banners com folga para troca).

### Armazenamento
- `caminhoOriginalLoja(ref)` em `apps/api/src/infra/armazenamento/caminhos.ts`: `originais/lojas/{tenant}/aparencia/{imagemId}-v{versao}` (privado, mesmo padrão de validação).

### Processamento compartilhado
- Extrair de `imagens-processamento.service.ts` a parte de sharp (baixar, conferir bytes/formato/dimensões, gerar WebPs, sem metadados) para uma função comum, p.ex. `gerarDerivadas(armazenamento, caminhoOriginal, tipoDeclarado, caminhoDaLargura)` em `apps/api/src/infra/armazenamento/` ou no catálogo, usada pelos dois serviços. Sem mudança de comportamento para o produto.
- Fila: a mesma `imagens` (mesmo `dadosJobImagemSchema`), com nomes de job novos `processar-loja`, `expirar-loja`, `apagar-loja` (`TipoJobImagem` ampliado; `idJobImagem` já inclui o tipo). Mantém um único consumidor com concorrência 1 (memória do sharp).

### Módulo `aparencia` (API)
- `ImagensLojaService` (`apps/api/src/modules/aparencia/imagens-loja.service.ts`): `listar`, `solicitarEnvio` (limite por loja com trava, limitador por minuto no Redis com a loja na chave), `substituir` (nova versão), `confirmar` (HEAD fora da transação, condicional por versão e status), `apagar` (exclusão lógica + jobs de limpeza; **409 se usada** em `temas_loja.rascunho` ou `publicado`, conferido com `imagensDoTema` sob `FOR UPDATE` em `temas_loja` para não correr com um salvar/publicar). `tenant_id` explícito nas consultas além da RLS.
- Generalizar o limitador (`limitar`) se for trivial; senão duplicar com a mesma chave `chaveRedisDaLoja`.
- `ImagensLojaController` sob `painel/aparencia/imagens`: `GET` (`loja.ler`), `POST envio`, `POST :id/substituir`, `POST :id/confirmar`, `DELETE :id` (`aparencia.editar`), todos `Cache-Control: no-store`.
- `ImagensLojaProcessamentoService` (worker): `processar`, `marcarFalha`, `expirar`, `apagar`, iguais aos do produto, usando os caminhos da loja. Registrado num `AparenciaWorkerModule` (ou no `CatalogoWorkerModule` via o consumidor) e o `ConsumidorImagens` despacha os novos nomes.
- Publicar o tema já exige imagens prontas (`conferirImagens`); nada muda lá.

### Auditoria e logs
- `auditoria_loja`: envio, troca e exclusão de imagem da loja (como as do produto, se o produto audita; conferir e seguir o mesmo padrão).
- Logs só com ids e versão.

## Arquivos principais
- `packages/contratos/src/tema/` (ou `aparencia/`) e índice do pacote.
- `apps/api/src/infra/armazenamento/caminhos.ts`, `infra/filas/filas.ts`.
- `apps/api/src/modules/catalogo/imagens-processamento.service.ts` (extração), `catalogo-worker.module.ts` (despacho).
- `apps/api/src/modules/aparencia/{imagens-loja.service,imagens-loja.controller,imagens-loja-processamento.service,aparencia.module}.ts`.
- Sem migração nova (tabela, RLS, índice e grants já existem; conferir se falta índice para a contagem por loja: `imagens_loja_tenant_criado_idx` cobre).

## Testes
- Unidade: `caminhoOriginalLoja` (rejeita segmentos inválidos).
- e2e `apps/api/test/aparencia/imagens-loja.e2e.spec.ts` (MinIO do compose; pulado sem ele, como os de imagens do produto): envio → PUT → confirmar → worker → `pronta` com larguras; arquivo diferente do declarado → 422 e apaga; limite por loja; expiração; exclusão bloqueada se usada no rascunho/publicado (409) e liberada depois; publicar tema com a imagem pronta mostra as versões na vitrine.
- Isolamento: loja B não lista, confirma, troca nem apaga imagem da loja A (404); caminhos sempre com a loja do contexto.
- Regressão: e2e das imagens do produto continua passando após a extração.

## Docs
- Decisão 0007: seção "Fatia 2" (rotas, permissões, limite, 409 na exclusão, fila compartilhada com nomes novos) e pendências (histórico referenciando imagem excluída → fatia 3).
- `docs/planos/etapa-4-loja-checkout.md`: marcar fatia 2.

## Verificação e fechamento
1. `docker-subir-etapa`: Postgres (Testcontainers), Redis e MinIO.
2. `pnpm --filter @ecommerce/contratos build` e `pnpm turbo run lint typecheck test --filter=...[origin/main]`.
3. `pnpm --filter @ecommerce/api test:e2e` com `REDIS_URL`, focando `aparencia/`, `catalogo/` (imagens) e `isolamento/`.
4. `seguranca-revisor` antes do commit. Commit: "Aparência (4c, fatia 2): envio e processamento das imagens da loja".
5. `docker-parar-tudo`.
