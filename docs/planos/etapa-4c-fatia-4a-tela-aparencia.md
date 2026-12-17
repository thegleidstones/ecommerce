# Etapa 4c, fatia 4a: tela Aparência (editor, imagens, banners, pré-visualização e publicação)

## Contexto
A 4c (decisão 0007) tem as fatias 1 (pedidos), 2 (API das imagens da aparência) e 3 (API do histórico do tema) feitas. Falta a tela: hoje o tema só muda pela semente ou chamando a API direto. A fatia 4 foi dividida (decidido com o usuário em 17/12/2026):
- **4a (esta):** tela `/aparencia` no painel: cores (com contraste), fontes, borda, modelos de cabeçalho e rodapé, logo e banners (envio, escolha, exclusão), pré-visualização ao vivo, salvar rascunho e publicar.
- **4b (próxima):** histórico na mesma tela (lista, pré-visualizar uma versão, restaurar).

Também decidido: **pré-visualização é uma maquete no painel** (sem rota nova na API nem na loja) e o **link de banner para produto usa busca por nome** (`GET /painel/produtos?q=`), categoria por lista.

Só painel (e, se preciso, pequenas exportações no contrato). Sem migração e sem rota nova na API. Copiar este plano para `docs/planos/etapa-4c-fatia-4a-tela-aparencia.md`.

## Contrato (reaproveitar, quase nada novo)
Em `packages/contratos/src/tema/tema.ts` e `tema/imagens-aparencia.ts` já existem: `temaSchema`, `TEMA_PADRAO`, `PARES_CONTRASTE`, `razaoContraste`, `FONTES_TEMA`, `RAIOS_BORDA_TEMA`, `MODELOS_CABECALHO/RODAPE`, `MAXIMO_BANNERS`, `variaveisCssDoTema`, `imagensDoTema`, `caminhoDoLink`, `temaPainelRespostaSchema`, `salvarRascunhoTemaEntradaSchema`, `publicarTemaEntradaSchema`, `imagemAparenciaRespostaSchema`, `listaImagensAparenciaRespostaSchema`, `solicitarEnvioImagemAparenciaEntradaSchema`, `LIMITE_IMAGENS_APARENCIA`, `envioImagemRespostaSchema`, `srcsetDaImagem`.
- Possível acréscimo: rótulos em português das opções fechadas ficam no painel (`lib/textos.ts`), não no contrato.

## Painel (`apps/painel/src/`)
**Menu** (`componentes/moldura.tsx`): item "Aparência" (`/aparencia`) com `permissao: 'loja.ler'`. Sem `aparencia.editar` (operador e somente leitura), a tela abre só leitura: campos desabilitados, sem salvar/publicar/enviar/excluir (a API confere de novo).

**Fontes** (`app/fontes-tema.ts`): mesmas fontes de `apps/loja/src/app/fontes.ts` via `next/font/google` (baixadas no build, servidas do próprio domínio, `preload: false`), definindo as variáveis de `VARIAVEIS_FONTE`; classes aplicadas só no contêiner da pré-visualização. Conferir que o export estático as inclui.

**Biblioteca** (`lib/`):
- `lib/aparencia.ts`: chamadas tipadas — `buscarTema`, `salvarRascunho(tema, revisao)`, `publicar(revisao)`, `listarImagens`, `excluirImagem`; e `enviarImagemAparencia` reaproveitando `enviarArquivo` e `pedidoDeEnvio`/validação de `lib/imagens.ts` (generalizar `enviarImagem` para aceitar os caminhos `/painel/aparencia/imagens/envio`, `:id/substituir` e `:id/confirmar`, sem duplicar o fluxo PUT assinado).
- Funções puras testáveis: `problemasContraste(cores)` (a partir de `PARES_CONTRASTE`, para mostrar a razão ao lado de cada cor enquanto digita), `imagemEmUso(tema, publicado, id)` (para esconder/explicar exclusão bloqueada; a API responde 409 de todo modo) e `pendenciasDoTema(tema, imagens)` (imagem não pronta → aviso antes de publicar).

**Tela** `app/(painel)/aparencia/` (export estático, `'use client'`, mesmo padrão de `produtos/editar/`):
- `page.tsx` + `aparencia.tsx`: carrega `GET /painel/tema` e `GET /painel/aparencia/imagens`; formulário `react-hook-form` + `zodResolver(temaSchema)` sobre o **rascunho**; estado `revisao`. No desktop, duas colunas (formulário | pré-visualização fixa); no celular, abas "Editar / Ver prévia".
- `secao-cores.tsx`: 4 cores (`<input type="color">` + texto #rrggbb), razão de contraste e selo "ok/insuficiente" por par.
- `secao-estilo.tsx`: fonte de títulos e de texto (amostra com a própria fonte), raio da borda, modelo de cabeçalho e de rodapé (rádios com rótulos).
- `secao-imagens.tsx`: galeria das imagens da loja (status, srcset, limite 20, envio com progresso, troca, exclusão com 409 explicado), sondagem a cada 2 s enquanto houver `enviando/processando` (igual à das imagens do produto). Botão "Usar como logo" / "Remover logo".
- `secao-banners.tsx`: até `MAXIMO_BANNERS`, adicionar a partir da galeria, reordenar (subir/descer, sem arrastar), título, subtítulo, texto alternativo e link (`inicio` | categoria da árvore `categoriasEmArvore` | produto por busca com atraso de 300 ms em `/painel/produtos?q=&porPagina=10`, guardando o slug).
- `previa-tema.tsx`: maquete com `style={variaveisCssDoTema(estilo)}` no contêiner (só variáveis CSS inline: sem `<style>` nem CSS livre), cabeçalho nos 3 modelos, logo ou nome da loja, primeiro banner (com título/subtítulo/botão), 4 cartões de produto fictícios e rodapé nos 3 modelos. Se o estilo atual for inválido (contraste), mostra o último válido com aviso. Seletor "Rascunho / Publicado".
- Barra de ações (`componentes/barra-salvar.tsx`): "Salvar rascunho" (PUT, atualiza `revisao`), "Publicar" (salva se houver mudança e publica com a revisão; 422 mostra a mensagem e as imagens pendentes), selo "Alterações não publicadas" (`alteracoesPendentes`). 409 `EDITADO_POR_OUTRO`: aviso com "Recarregar" (sem sobrescrever). Aviso ao sair com mudanças não salvas (`beforeunload`).
- Problemas de campo do 400 (`ErroApi.problemas`) mapeados para o formulário, como nas telas do catálogo.
- Nada guardado no navegador; URLs assinadas nunca em log nem mensagem.

## Testes
- Unidade (vitest, `apps/painel/src/lib/*.spec.ts`): `problemasContraste`, `imagemEmUso`, `pendenciasDoTema`, montagem dos caminhos de envio da aparência e o fluxo `enviarImagemAparencia` com `api` e `enviar` falsos (como `imagens.spec.ts`).
- Sem e2e novo na API (rotas inalteradas). Regressão rápida: `pnpm --filter @ecommerce/api test:e2e` focado em `aparencia/` só se algo no contrato mudar.
- Verificação no navegador (preview do painel em `localhost:3001` com API, seed Aurora): editar cores e ver a prévia e o contraste; enviar logo e banner (MinIO), esperar `pronta`, usar no tema; link para categoria e produto; salvar, publicar e conferir a vitrine (`lojas.localhost`); 409 abrindo em duas abas; papel somente leitura vê tudo desabilitado; layout no celular (375 px).

## Docs
- Decisão 0007: seção "Fatia 4a" (tela, prévia por maquete com variáveis inline, fontes servidas pelo painel, link de produto por busca, permissões na tela) e atualizar a situação; fatia 4 dividida em 4a/4b.
- `docs/planos/etapa-4-loja-checkout.md`: item 4 vira 4a (feito) e 4b (histórico na tela).

## Verificação e fechamento
1. `docker-subir-etapa`: Postgres, Redis e MinIO (envio de imagens) para rodar API, worker e painel.
2. `pnpm --filter @ecommerce/contratos build` (se mudar), `pnpm turbo run lint typecheck test build --filter=...[origin/main]` e `pnpm format:check`.
3. Verificação no navegador (acima), com captura da tela.
4. `seguranca-revisor` antes do commit. Commit: "Aparência (4c, fatia 4a): tela de edição, imagens e publicação do tema".
5. `docker-parar-tudo`.

