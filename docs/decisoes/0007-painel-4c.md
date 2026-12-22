# 0007: Telas do painel da Etapa 4c (pedidos, imagens da loja, tema)

Data: 17/12/2026. Situação: **Decidido** (fatias 1, 2, 3, 4a e 4b feitas; 4c fechada em 17/12/2026). Plano das fatias: `docs/planos/etapa-4-loja-checkout.md` (seção 4c), `docs/planos/etapa-4c-fatia-1-pedidos.md`, `docs/planos/etapa-4c-fatia-2-imagens-loja.md` `docs/planos/etapa-4c-fatia-3-historico-tema.md`, `docs/planos/etapa-4c-fatia-4a-tela-aparencia.md` e `docs/planos/etapa-4c-fatia-4b-historico-tela.md`.

A 4c fica em 4 fatias: (1) pedidos, lista e detalhe; (2) envio e processamento de `imagens_loja` (logo e banners); (3) histórico do tema e "voltar à anterior"; (4) tela Aparência com pré-visualização no cliente (`cssDoTema`).

## Fatia 1: pedidos no painel (17/12/2026)

| Tema                | Decisão                                                                                                                                                                                                                                                     | Motivo                                                                                                                                          |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Permissão           | `pedidos.ler`, para os **4 papéis** (dono, gerente, operador e somente leitura). Dá a lista e o detalhe, com nome, e-mail, telefone e endereço do cliente.                                                                                                  | O operador precisa do endereço para enviar. Decidido com o usuário em 17/12/2026.                                                              |
| CPF                 | Sai **sempre mascarado** (`mascararCpf`, no contrato: `***.456.789-**`). A API aplica a máscara; o CPF completo nunca sai dela. Não existe filtro nem busca por CPF.                                                                                        | Minimização (LGPD): o CPF serve à nota fiscal, que fica na API. Decidido com o usuário em 17/12/2026.                                          |
| Cobranças           | O detalhe lista todas as tentativas (status, método, valor, prazo e atualização), **sem** `pix_copia_cola`, `id_externo` nem chave de idempotência. O serviço seleciona só as colunas que saem.                                                             | O lojista não precisa do código nem do id no provedor; ficam fora por padrão em vez de filtrados na saída.                                    |
| Rotas e módulo      | `GET /painel/pedidos` (filtros `status`, `numero`, `de`, `ate`, paginação) e `GET /painel/pedidos/:id`, com `Cache-Control: no-store`. Módulo `PedidosPainelModule`, só no `AppModule`; o `PedidosModule` continua sem controller porque o worker o importa. | O worker não ganha rotas.                                                                                                                       |
| Consultas           | `tenant_id` explícito em toda consulta, além da RLS. Ordem `created_at desc, numero desc`; total por `count(*) over ()`. Índice novo `(tenant_id, status, created_at desc)` (migração 0018, `CREATE INDEX` comum: a tabela ainda é pequena). Pedido de outra loja ou inexistente: 404. | Defesa em profundidade e o mesmo padrão do catálogo.                                                                                           |
| Período             | `de` e `ate` são dias (AAAA-MM-DD), inclusivos, no fuso fixo `America/Sao_Paulo` (`FUSO_PEDIDOS_PAINEL` no contrato). `de` maior que `ate` é 400.                                                                                                           | Todas as lojas estão no Brasil e a loja ainda não guarda o próprio fuso.                                                                        |
| Leitura sem auditoria | Ver a lista ou o detalhe **não** grava em `auditoria_loja`, como a leitura do catálogo. Negações (sem vínculo, sem permissão) continuam auditadas pelo guard.                                                                                            | Volume alto e baixo valor para o lojista hoje. **Reavaliar com o jurídico** (registro de acesso a dado pessoal do comprador).                  |
| Logs                | O módulo não registra nada do cliente.                                                                                                                                                                                                                      | Segredos e dados pessoais fora dos logs.                                                                                                        |
| Painel              | Telas `/pedidos` (filtros na query string, cartões no celular e tabela no desktop, selo de status e paginação) e `/pedidos/detalhe?id=` (exportação estática, sem rota dinâmica). Item "Pedidos" no menu só com `pedidos.ler`. Nada guardado no navegador. | Mesmo padrão das telas do catálogo.                                                                                                             |
| `PedidosService.buscar` | Removido (filtrava só por `id` e não tinha chamador em `src`). Os testes leem o pedido direto, sob a RLS da loja.                                                                                                                                       | Pendência da 0006 (baixo da revisão transversal).                                                                                               |

## Fatia 2: imagens da aparência (17/12/2026)

Plano: `docs/planos/etapa-4c-fatia-2-imagens-loja.md`. Só API e testes; a tela fica na fatia 4.

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Rotas e permissões | `GET /painel/aparencia/imagens` (`loja.ler`); `POST envio`, `POST :id/substituir`, `POST :id/confirmar` e `DELETE :id` (`aparencia.editar`). Todas com `Cache-Control: no-store`. Imagem de outra loja ou inexistente: 404. | Mesmo fluxo das imagens do produto (decisão 0004): PUT assinado direto ao armazenamento, confirmação com HEAD fora da transação, worker gera as WebP. |
| Contrato | `solicitarEnvioImagemAparenciaEntradaSchema` (só tipo e tamanho, estrito), `imagemAparenciaRespostaSchema` (id, status, versões, criadoEm), lista em `{ itens }` e `LIMITE_IMAGENS_APARENCIA = 20`. O envio responde `envioImagemRespostaSchema`. | O nome "imagemLoja…" já era da imagem de produto na vitrine (`imagemLojaRespostaSchema`); "Aparencia" evita a confusão. |
| Limite por loja | 20 imagens não excluídas (as que falharam contam; o lojista apaga). Trava por loja na transação com `pg_advisory_xact_lock(hashtextextended('imagens_loja:<loja>', 0))`; limitador por minuto no Redis com a loja na chave (`imagens-loja-envio` 30/min, `imagens-loja-confirmar` 60/min). | Não há linha de loja que o papel `app` possa travar (FOR UPDATE exige UPDATE em `tenants`, e `temas_loja` pode não existir). A trava é por transação: vale com o pool em modo transação. |
| Exclusão em uso | `DELETE` de imagem usada pelo **rascunho ou pelo tema publicado** responde 409. O histórico (`temas_loja_versoes`) não bloqueia. Tema gravado fora do schema atual: procura o id no JSON, para nunca liberar uma imagem que ele possa usar. | Decidido com o usuário em 17/12/2026. |
| Troca em uso | `substituir` de imagem usada pelo **tema publicado** também responde 409 (no rascunho é permitido). Para trocar o logo publicado, envia-se outra imagem e troca-se no tema. | **Mudança em relação ao plano:** a troca põe a imagem em `enviando`, e a vitrine (que só mostra imagens prontas) ficaria sem o logo até o processamento acabar, ou para sempre se ele falhar. |
| Concorrência com o tema | A exclusão e a troca travam a imagem (`FOR UPDATE`) e depois leem `temas_loja` sem trava; salvar e publicar o tema passam a conferir as imagens com `FOR SHARE`. Ou o tema espera a exclusão e já vê a imagem excluída (422), ou a exclusão espera o tema e vê o rascunho novo (409). | **Mudança em relação ao plano** (que previa `FOR UPDATE` em `temas_loja`): antes do primeiro rascunho não há linha a travar, e a ordem inversa da do salvar (tema → imagens) poderia travar as duas transações. |
| Processamento | O trecho do sharp (baixar, conferir bytes, formato e dimensões, gerar WebP sem metadados) saiu para `gerarDerivadas` em `infra/armazenamento/derivadas.ts`, usado pelo produto e pela aparência; `imagens.regras.ts` foi junto para `infra/armazenamento/`. Sem mudança de comportamento para o produto. | Uma só implementação da validação de arquivo. |
| Fila | A mesma fila `imagens` e o mesmo `dadosJobImagemSchema`, com os jobs `processar-loja`, `expirar-loja` e `apagar-loja` (o id do job já inclui o tipo). O `ConsumidorImagens` despacha para `ImagensLojaProcessamentoService` (`AparenciaWorkerModule`) e marca a falha também nas imagens da loja. | Um único consumidor com concorrência 1 (memória do sharp). |
| Armazenamento | Original privado em `originais/lojas/{loja}/aparencia/{imagem}-v{versao}` (`caminhoOriginalLoja`, mesma validação de segmentos); derivadas públicas em `publico/lojas/{loja}/aparencia/…` (já existiam). | Caminhos sempre com a loja, montados da linha lida sob RLS. |
| Auditoria e logs | `auditoria_loja`: `aparencia.imagem_enviada`, `aparencia.imagem_trocada` e `aparencia.imagem_excluida`, com alvo `imagem_loja:<id>` e a versão. Logs só com ids, versão e tipo de job. | As imagens do produto não são auditadas; as da aparência sim, como o restante do módulo (rascunho e publicação do tema). |
| Limitador | `limitarPorMinuto` em `infra/redis/limite-por-minuto.ts`, usado pelas imagens do produto e da aparência. | Era um método privado das imagens do produto. |

### Pendências da fatia 2

- ~~**Histórico do tema com imagem excluída** (fatia 3)~~: resolvido na fatia 3 (a restauração tira a imagem excluída e avisa).
- Tela de envio e escolha das imagens na Aparência (fatia 4).
- **Limpeza perdida se a fila cair depois do COMMIT:** os jobs `apagar-loja` são enfileirados fora da transação (como os do produto). Se a fila falhar, a linha fica excluída e os arquivos órfãos. Resolver junto com o produto: varredura periódica no worker das linhas com `excluido_em` ou o outbox.
- **Original guardado com EXIF/GPS (LGPD):** o original privado fica até a exclusão da imagem, com os metadados (como no produto). Decidir com o jurídico o prazo de retenção, ou apagar o original depois de gerar as derivadas.

### Revisão de segurança da fatia 2 (17/12/2026)

`seguranca-revisor`: nada crítico, alto ou médio. Entraram nesta fatia os baixos: `tenant_id` explícito nas consultas do worker das imagens da loja e em `conferirImagens` do tema (defesa em profundidade); troca que expira ou falha apaga já os arquivos das versões anteriores (antes ficavam públicos até a exclusão); leitura sem trava no retorno do `confirmar` concorrente. A limpeza depois do COMMIT e a retenção do original ficaram nas pendências acima.

## Fatia 3: histórico do tema e "voltar à anterior" (17/12/2026)

Plano: `docs/planos/etapa-4c-fatia-3-historico-tema.md`. Só API e testes; a tela fica na fatia 4. Sem migração: `temas_loja_versoes` (só SELECT e INSERT para o papel `app`, RLS) e o índice único `(tenant_id, versao)` já existiam.

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Rotas e permissões | `GET /painel/tema/versoes` e `GET /painel/tema/versoes/:versao` (`loja.ler`); `POST /painel/tema/versoes/:versao/restaurar` (`aparencia.editar`, 200). Todas com `Cache-Control: no-store`. `:versao` é inteiro de 1 a 2³¹−1 (só dígitos, sem zero à esquerda; 400 fora disso). Versão inexistente ou de outra loja: 404. | Mesmas permissões de ler e editar o tema. |
| Lista | Paginada (padrão 20, máximo 100), da mais nova para a mais antiga, total por `count(*) over ()`, `tenant_id` explícito além da RLS. Cada item: `versao`, `publicadoEm`, `atual`, `imagensIndisponiveis` e `valida`, sem o conteúdo. As imagens de toda a página são conferidas numa consulta só, sem trava. | O detalhe (`GET :versao`) traz o tema, para a pré-visualização da fatia 4. |
| Restaurar | Copia a versão para o **rascunho** (nova revisão, 409 `EDITADO_POR_OUTRO` se a revisão enviada divergir). A vitrine só muda quando o lojista publicar; sem evento no outbox. Restaurar a versão atual é permitido (descarta o rascunho em edição). | Decidido com o usuário em 17/12/2026: o fluxo de publicar continua único. |
| Imagem excluída | A versão é restaurada sem ela: logo vira `null`, o banner sai. A resposta traz `imagensRemovidas: { logo, banners }`; a lista já marca `imagensIndisponiveis`. Imagem em `falhou` ou `processando` não é removida (publicar já recusa com 422). Função pura `removerImagens` no contrato. | Decidido com o usuário em 17/12/2026. Fecha a pendência da fatia 2. |
| Formato antigo | Versão cujo JSON não passa no `temaSchema` atual: `valida: false` na lista, 422 ao abrir e ao restaurar. | O JSON nunca chega ao painel nem ao rascunho sem validação. |
| Travas | `temas_loja FOR UPDATE` (a mesma do salvar), depois as imagens com `FOR SHARE` (`imagensDisponiveis`, extraída de `conferirImagens`). | Mesma ordem do salvar e do publicar (tema → imagens): sem deadlock com a exclusão de imagem da fatia 2. |
| Retenção | Guarda tudo, sem limpeza; a tabela continua imutável. | Decidido com o usuário em 17/12/2026. |
| Auditoria | `tema.versao_restaurada`, alvo `tema:v{versao}`, dados `{ versao, revisao, logo_removido, banners_removidos }`, sem o conteúdo. Chaves `logo_removido` e `banners_removidos` entraram na lista fechada da auditoria. | Como o salvar e o publicar. |
| Testes | Unidade (`removerImagens` e schemas) e e2e `test/aparencia/tema-historico.e2e.spec.ts` com lojas próprias (os e2e rodam em paralelo e o do tema usa a Aurora). A suíte de isolamento das rotas passou a preencher `:versao` com uma versão gravada só na loja B (antes todo parâmetro era um UUID). | — |

### Revisão de segurança da fatia 3 (17/12/2026)

`seguranca-revisor`: nada crítico, alto ou médio. Entrou o baixo sobre a ordem dos erros: restaurar versão inexistente responde 404 mesmo com a revisão desatualizada (a leitura da versão não trava nada). Ficaram nas pendências abaixo os baixos de padrões anteriores a esta fatia.

## Fatia 4a: tela Aparência (17/12/2026)

Plano: `docs/planos/etapa-4c-fatia-4a-tela-aparencia.md`. A fatia 4 foi dividida com o usuário em 17/12/2026: **4a** é a tela de edição, imagens, prévia e publicação; **4b** é o histórico na mesma tela (esboço em `docs/planos/etapa-4c-fatia-4b-historico-tela.md`). Só painel: sem migração, sem rota nova na API e sem mudança no contrato.

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Tela | `/aparencia` (export estático, `'use client'`), item "Aparência" no menu com `loja.ler`. Formulário `react-hook-form` + `zodResolver(temaSchema)` sobre o **rascunho**, com a `revisao` lida. Seções: cores (com a razão de contraste de cada par de `PARES_CONTRASTE` enquanto digita), fontes e estilo, logo e imagens, banners. No desktop (≥ 1100 px), formulário e prévia fixa lado a lado; no celular, abas "Editar / Ver prévia". | Mesmo schema da API (contrato primeiro). |
| Prévia | **Maquete no painel**, sem rota nova na API nem na loja: só `style={variaveisCssDoTema(estilo)}` no contêiner (variáveis CSS inline do contrato, nada de `<style>` nem CSS livre). Cabeçalho e rodapé nos 3 modelos, logo ou nome, primeiro banner, cartões fictícios. Estilo inválido (contraste): mostra o último válido com aviso. Seletor "Em edição / Publicado". | Decidido com o usuário em 17/12/2026. |
| Fontes | `app/fontes-tema.ts` com as mesmas fontes da loja via `next/font/google` (baixadas no build, servidas pelo próprio painel, `preload: false`); as classes só valem no contêiner da tela. O export estático inclui os `.woff2`. | Sem terceiros em tempo de execução. |
| Imagens | Galeria com status, envio com progresso (limite de 20), troca de arquivo, exclusão, "Usar como logo" e "Usar em banner"; sondagem a cada 2 s (até 2 min) enquanto houver `enviando`/`processando`. O fluxo de envio de `lib/imagens.ts` foi generalizado (`enviarPorCaminhos`) e serve às imagens do produto e da aparência. Exclusão desabilitada (com explicação) se a imagem está no formulário, no rascunho salvo ou no publicado; troca desabilitada se está no publicado (a API responde 409 de todo modo). | Mesmas regras da fatia 2, explicadas antes do clique. |
| Banners | Até `MAXIMO_BANNERS`, reordenar com subir/descer (sem arrastar), título, subtítulo, texto alternativo e link: início, categoria (árvore) ou produto por **busca por nome** (`GET /painel/produtos?q=&porPagina=10`, atraso de 300 ms), guardando só o slug. | Decidido com o usuário em 17/12/2026. Link nunca é URL livre. |
| Salvar e publicar | "Salvar rascunho" (PUT com a revisão). "Publicar" salva antes se houver mudança (ou se a loja nunca salvou) e publica com a revisão nova. 409: aviso "alterado por outra pessoa" com "Recarregar" (descarta, nunca sobrescreve). 422: mensagem da API e a lista das imagens pendentes (`pendenciasDoTema`, com a galeria relida). 400: problemas levados aos campos (`tema.` tirado do caminho). Aviso do navegador ao sair com mudanças não salvas (`beforeunload`). | — |
| Permissões | Sem `aparencia.editar` (operador e somente leitura): tudo num `fieldset` desabilitado, sem barra de salvar nem envio; a API confere de novo. | — |
| Dados no navegador | Nada guardado (só o id da loja, já existente). URLs assinadas não vão para log nem mensagem. | — |
| Testes | Unidade em `apps/painel/src/lib/aparencia.spec.ts`: `problemasContraste`, `estiloValido`, `imagemEmUso`, `pendenciasDoTema`, `mesmoTema`, caminhos e fluxo de envio da aparência com `api` e `enviar` falsos. Sem e2e novo (rotas inalteradas). Verificado no navegador com a Aurora: contraste e prévia, envio de logo e banner (MinIO e worker), link por busca de produto, publicar (vitrine mostrou logo e banner), 409 com "Recarregar", operador só leitura e layout em 375 px. | — |

### Revisão de segurança da fatia 4a (17/12/2026)

`seguranca-revisor`: nada crítico nem alto. Entraram nesta fatia:

- **Médio:** chamadas encadeadas (salvar e publicar, envio de vários arquivos) liam o `x-loja` a cada requisição; depois de "Trocar loja" no meio delas, iriam para a outra loja. A tela usa `clienteDaLoja(loja.id)` (`lib/api.ts`), preso à loja em que abriu. A mesma situação existe nas imagens do produto (`produtos/editar/secao-imagens.tsx`): fica nas pendências.
- **Baixo:** erro de envio mostra só mensagens nossas (`ErroEnvioArquivo`, `ErroApi`); erros do navegador viram texto genérico (podiam citar a URL assinada). `enviarPorCaminhos` recebe a entrada tipada pelo contrato. A galeria saiu do `fieldset` desabilitado, para o somente leitura usar "Verificar de novo".

## Fatia 4b: histórico na tela Aparência (17/12/2026)

Plano: `docs/planos/etapa-4c-fatia-4b-historico-tela.md`. Só painel e docs: sem migração, sem rota nova e sem mudança no contrato (usa as rotas da fatia 3). Fecha a 4c.

| Tema | Decisão | Motivo |
| --- | --- | --- |
| Lista | Seção "Histórico" (`secao-historico.tsx`) abaixo dos banners, fora do `fieldset` desabilitado: o somente leitura também lista e vê. Cartões em todas as larguras, 10 por página (`VERSOES_POR_PAGINA`), "Versão N", data, selo "Atual", aviso "N imagem(ns) excluída(s): sairá(ão) ao restaurar" e, para `valida: false`, "Formato antigo, não pode ser aberta" com os botões desabilitados. Relê a lista a cada publicação (chave com `dados.versao`) e depois de restauração recusada. Vazio: "Nenhuma publicação ainda." | Tudo o que a API da fatia 3 já devolve, sem chamada a mais. |
| Ver | Busca a versão (`GET :versao`) e abre a prévia num terceiro modo, "versão N do histórico", com "Fechar" (volta a "Em edição") e a nota "Imagens excluídas não aparecem". O modo da prévia passou a ser controlado pela tela (`ModoPrevia`). No celular, troca para a aba "Ver prévia" e volta ao topo da página. | Imagem excluída cai no espaço vazio que `ImagemTema` já mostrava. |
| Restaurar | Só com `aparencia.editar`. `window.confirm` (`textoConfirmarRestaurar`) avisa que as mudanças não salvas se perdem e que o rascunho não publicado é substituído; a loja só muda ao publicar. Chama a API com a `revisao` lida; o formulário recebe o novo rascunho e a prévia volta a "Em edição". Sucesso: "Versão N copiada para o rascunho. Publique para a loja mudar." mais `textoImagensRemovidas`. 409: o mesmo aviso "alterado por outra pessoa" com "Recarregar". 404 e 422: mensagem da API e lista relida. | Mesmo fluxo único de publicar (fatia 3). |
| Testes | Unidade em `apps/painel/src/lib/aparencia.spec.ts`: as 3 chamadas com `fetch` falso (caminho, método, corpo, `porPagina`), `textoImagensRemovidas` e `textoConfirmarRestaurar`. Sem e2e novo (rotas inalteradas; a fatia 3 cobre API e isolamento). Verificado no navegador com a Aurora: publicar (lista relida, selo "Atual"), "Ver" em 1280 e 375 px, restaurar com e sem mudanças pendentes (texto do confirm), 409 com duas abas, imagem excluída (marcada só no banco e desfeita depois: aviso na lista, prévia sem o logo e "O logo saiu porque a imagem foi excluída.") e operador sem "Restaurar". | — |

### Revisão de segurança da fatia 4b (17/12/2026)

`seguranca-revisor`: nada crítico, alto nem médio. Os quatro baixos entraram nesta fatia: resposta atrasada do "Ver" não passa por cima de uma escolha mais nova na prévia (contador de pedidos); erro do "Ver" separado do erro da lista; "Ver" com 404 ou 422 relê a lista; `restaurar` confere `aparencia.editar` também na função (a API confere de novo).

## Cancelar pedido (etapa 5, fatia 9b, 22/12/2026)

Seção "Cancelar pedido" no fim do detalhe, para dono e gerente (`pedidos.cancelar`). Regras e textos na decisão 0008.

## Pendências

- **Listas paginadas (baixo, revisão da fatia 3):** página além do fim responde `total: 0` (o total vem de `count(*) over ()` das linhas da página); `pagina` sem máximo em `paginacaoConsultaSchema`. Vale para todas as listas: contar à parte quando a página vier vazia e limitar `pagina` (ex.: 10.000).
- **`no-store` nas respostas de erro do painel (baixo, revisão da fatia 3):** `@Header` só vale no sucesso; um hook global para `/painel/*` cobriria 404 e 422.
- **Exportação dos pedidos** (CSV) e **busca por e-mail ou nome do cliente**: fora da fatia 1. Busca por CPF continua fora (minimização); se o atendimento exigir, avaliar busca por CPF completo que só compara, sem devolver.
- **Fuso da loja:** guardar o fuso na loja quando houver loja fora do horário de Brasília; o filtro de período e as datas do painel passam a usá-lo.
- **Auditoria de leitura de dado pessoal** (ver o detalhe do pedido): decidir com o jurídico.
- **Acesso assistido da equipe (Master):** quando existir, `GET /painel/pedidos` e `GET /painel/pedidos/:id` feitos por sessão de suporte geram registro em auditoria, com o motivo, independentemente da decisão sobre a auditoria de leitura do lojista (ARQUITETURA, seções 5 e 6: "todo acesso gera auditoria").
- **`redact` do logger** (já na 0006): `email` e `documento` em qualquer nível; vale também para os campos do cliente (`clienteEmail`, `clienteNome`, `clienteCpf`, `clienteTelefone`) se algum dia forem logados.
- **Loja fixa nas chamadas encadeadas das outras telas (médio, revisão da fatia 4a):** usar `clienteDaLoja` também nas imagens do produto e nos formulários do catálogo, ou levar a loja da sessão ao cliente num lugar só.

## Revisão de segurança da fatia 1 (17/12/2026)

`seguranca-revisor`: nada crítico nem alto. Conferidos isolamento (tenant_id explícito e 404), parâmetros no SQL, CPF mascarado, cobranças sem código Pix nem id externo, `no-store`, permissão, logs e navegador. Entraram nesta fatia:

- **Médio:** pendência do acesso assistido da equipe (acima) e comentário no controller.
- **Baixo:** o detalhe seleciona só as colunas usadas (hash, chave de idempotência e carrinho fora); `cpfMascarado` no contrato só aceita o formato mascarado.
- **Baixo, SQL cru aprovado:** a lista usa `tx.execute(sql…)` (subconsulta da soma de quantidades e `count(*) over ()`), no mesmo padrão de `ProdutosService.listar`. Todos os valores são parâmetros, os filtros vêm validados pelo Zod e o `tenant_id` é explícito.
