# 0007: Telas do painel da Etapa 4c (pedidos, imagens da loja, tema)

Data: 17/12/2026. Situação: **Em andamento** (fatias 1, 2 e 3 feitas). Plano das fatias: `docs/planos/etapa-4-loja-checkout.md` (seção 4c), `docs/planos/etapa-4c-fatia-1-pedidos.md`, `docs/planos/etapa-4c-fatia-2-imagens-loja.md` e `docs/planos/etapa-4c-fatia-3-historico-tema.md`.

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

## Pendências

- **Listas paginadas (baixo, revisão da fatia 3):** página além do fim responde `total: 0` (o total vem de `count(*) over ()` das linhas da página); `pagina` sem máximo em `paginacaoConsultaSchema`. Vale para todas as listas: contar à parte quando a página vier vazia e limitar `pagina` (ex.: 10.000).
- **`no-store` nas respostas de erro do painel (baixo, revisão da fatia 3):** `@Header` só vale no sucesso; um hook global para `/painel/*` cobriria 404 e 422.
- **Exportação dos pedidos** (CSV) e **busca por e-mail ou nome do cliente**: fora da fatia 1. Busca por CPF continua fora (minimização); se o atendimento exigir, avaliar busca por CPF completo que só compara, sem devolver.
- **Fuso da loja:** guardar o fuso na loja quando houver loja fora do horário de Brasília; o filtro de período e as datas do painel passam a usá-lo.
- **Auditoria de leitura de dado pessoal** (ver o detalhe do pedido): decidir com o jurídico.
- **Acesso assistido da equipe (Master):** quando existir, `GET /painel/pedidos` e `GET /painel/pedidos/:id` feitos por sessão de suporte geram registro em auditoria, com o motivo, independentemente da decisão sobre a auditoria de leitura do lojista (ARQUITETURA, seções 5 e 6: "todo acesso gera auditoria").
- **`redact` do logger** (já na 0006): `email` e `documento` em qualquer nível; vale também para os campos do cliente (`clienteEmail`, `clienteNome`, `clienteCpf`, `clienteTelefone`) se algum dia forem logados.
- Fatia 4 da 4c (tela Aparência, com o histórico e a restauração).

## Revisão de segurança da fatia 1 (17/12/2026)

`seguranca-revisor`: nada crítico nem alto. Conferidos isolamento (tenant_id explícito e 404), parâmetros no SQL, CPF mascarado, cobranças sem código Pix nem id externo, `no-store`, permissão, logs e navegador. Entraram nesta fatia:

- **Médio:** pendência do acesso assistido da equipe (acima) e comentário no controller.
- **Baixo:** o detalhe seleciona só as colunas usadas (hash, chave de idempotência e carrinho fora); `cpfMascarado` no contrato só aceita o formato mascarado.
- **Baixo, SQL cru aprovado:** a lista usa `tx.execute(sql…)` (subconsulta da soma de quantidades e `count(*) over ()`), no mesmo padrão de `ProdutosService.listar`. Todos os valores são parâmetros, os filtros vêm validados pelo Zod e o `tenant_id` é explícito.
