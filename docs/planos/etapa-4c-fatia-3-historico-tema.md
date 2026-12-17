# Etapa 4c, fatia 3: histórico do tema e "voltar à anterior"

## Contexto
A 4c tem 4 fatias (decisão 0007). As fatias 1 (pedidos) e 2 (imagens da aparência, commit 92e8df1) estão feitas. Hoje cada publicação grava uma linha imutável em `temas_loja_versoes` (migração 0012: só SELECT e INSERT, RLS), mas nada lê esse histórico. A fatia 3 entrega a API para listar as publicações e restaurar uma delas. Também fecha a pendência da fatia 2: uma versão antiga pode citar uma imagem já excluída, porque a exclusão não olha o histórico.

Decidido com o usuário (17/12/2026):
- **Restaurar copia a versão para o rascunho** (nova revisão). A vitrine só muda quando o lojista publicar pelo fluxo atual.
- **Imagem excluída:** a versão é restaurada sem ela (logo vira `null`, o banner sem imagem sai) e a resposta lista o que saiu. A lista do histórico já marca as versões com imagem indisponível.
- **Retenção:** guarda tudo, sem limpeza (a tabela continua imutável). A lista é paginada, 20 por página, da mais nova para a mais antiga.

Só API e testes; a tela (histórico na Aparência) fica na fatia 4. Copiar este plano para `docs/planos/etapa-4c-fatia-3-historico-tema.md`.

## Contrato (`packages/contratos/src/tema/tema.ts`)
- `versaoTemaResumoSchema`: `versao`, `publicadoEm`, `atual` (é a versão publicada agora), `imagensIndisponiveis` (int ≥ 0), `valida` (o JSON passa no `temaSchema` atual).
- `listarVersoesTemaConsultaSchema = paginacaoConsultaSchema` e resposta `listaPaginadaSchema(versaoTemaResumoSchema)` (de `catalogo/comum.ts`).
- `versaoTemaRespostaSchema`: resumo + `tema: temaSchema`, para a pré-visualização da fatia 4.
- `restaurarVersaoTemaEntradaSchema = z.strictObject({ revisao: z.int().min(0) })`, a revisão do rascunho que a pessoa viu (409 se divergir, como no salvar).
- `restaurarVersaoTemaRespostaSchema`: `temaPainelRespostaSchema` + `imagensRemovidas: { logo: boolean; banners: number }`.
- Função pura `removerImagens(tema, idsDisponiveis): { tema; removidas }` no contrato, com teste de unidade.

## API (`apps/api/src/modules/aparencia/`)
Rotas no `TemaController` (`painel/tema`), todas com `Cache-Control: no-store`:
- `GET versoes` (`loja.ler`): pagina por `versao desc`, com total por `count(*) over ()`. O índice único `(tenant_id, versao)` cobre a consulta. `tenant_id` explícito, além da RLS.
- `GET versoes/:versao` (`loja.ler`): `:versao` como inteiro ≥ 1 (pipe com Zod). Versão inexistente ou de outra loja: 404. JSON fora do schema: `valida: false` e 422 ao pedir o tema.
- `POST versoes/:versao/restaurar` (`aparencia.editar`, 200).

`TemaService.restaurarVersao(versao, entrada)`, numa transação:
1. `travar` (`temas_loja FOR UPDATE`, o mesmo do salvar), e a revisão é conferida (409 `EDITADO_POR_OUTRO`).
2. Lê a versão (`tenant_id` + `versao`). Ausente: 404. `lerTemaGravado` nulo: 422 ("versão num formato antigo, não pode ser restaurada").
3. Imagens: consulta as imagens de `imagensDoTema` não excluídas da loja com `FOR SHARE`. É a mesma ordem de travas do salvar (tema e depois imagens), sem risco de deadlock com a exclusão da fatia 2. Extrair de `conferirImagens` um `imagensDisponiveis(tx, ids)` reaproveitado. Aplica `removerImagens`.
4. Grava o rascunho (`revisao + 1`). `alteracoesPendentes` vem do `paraResposta` atual.
5. Auditoria `tema.versao_restaurada`, com alvo `tema:v{versao}` e dados `{ versao, revisao, imagensRemovidas }`, sem o conteúdo.
- Imagem em `falhou` ou `processando` não é removida (só as excluídas ou inexistentes): publicar já recusa com 422, e o lojista troca a imagem.
- Restaurar a versão publicada atual é permitido (descarta o rascunho em edição). Sem evento no outbox: nada muda na vitrine.

`imagensIndisponiveis` na lista: uma consulta só, com as imagens não excluídas da loja cujos ids aparecem nas versões da página, conferidas em memória. Não precisa de trava.

Sem migração: tabela, grants, RLS e índice já existem.

## Testes
- Unidade (contratos): `removerImagens` (logo, banners, nenhum, todos) e os schemas novos.
- e2e `apps/api/test/aparencia/tema-historico.e2e.spec.ts`, que reaproveita os auxiliares de `tema.e2e.spec.ts`. Imagens prontas são criadas direto no banco, sem MinIO, para não depender dele:
  - publicar 3 vezes, listar (ordem, `atual`, total e paginação) e ler o detalhe;
  - restaurar a v1: o rascunho fica igual à v1, a revisão sobe, `alteracoesPendentes` fica verdadeiro, a vitrine não muda e, depois de publicar, vira a v4;
  - revisão divergente: 409; versão inexistente: 404; `:versao` inválida: 400;
  - versão com logo e banner excluídos: `imagensIndisponiveis` na lista, restauração sem eles e `imagensRemovidas` correto;
  - JSON gravado fora do schema (inserido direto): `valida: false` e restaurar dá 422;
  - permissões: somente leitura lista e não restaura (403); auditoria gravada.
- Isolamento (`test/isolamento/` ou no próprio e2e): a loja B não lista, não lê e não restaura versões da loja A (lista vazia e 404).
- Regressão: `tema.e2e.spec.ts` e `imagens-loja.e2e.spec.ts`.

## Docs
- Decisão 0007: seção "Fatia 3", com as rotas, permissões, restaurar para o rascunho, imagem excluída removida com aviso, retenção sem limite e as travas. Fechar a pendência "histórico com imagem excluída" e atualizar a situação no topo.
- `docs/planos/etapa-4-loja-checkout.md`: marcar a fatia 3 como feita, com o link do plano.

## Verificação e fechamento
1. `docker-subir-etapa`: Redis (o Postgres sobe pelo Testcontainers; o MinIO não é necessário).
2. `pnpm --filter @ecommerce/contratos build`, depois `pnpm turbo run lint typecheck test --filter=...[origin/main]` e `pnpm format:check`.
3. `pnpm --filter @ecommerce/api test:e2e` com `REDIS_URL`, focado em `aparencia/` e `isolamento/`.
4. `seguranca-revisor` antes do commit. Commit: "Aparência (4c, fatia 3): histórico do tema e voltar à anterior".
5. `docker-parar-tudo`.
