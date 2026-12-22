# 0011: Painel Master (`apps/master`)

Data: 22/12/2026. Situação: **Em andamento** (etapa 7; fatias 1, 2, 3a, 3b, 4 e 5a feitas em 22/12/2026; 5b, telas do acesso, em 22/12/2026). Planos: `docs/planos/etapa-7-painel-master.md`, `etapa-7-fatia-2-suspender-loja.md`, `etapa-7-fatia-3-equipe.md`, `etapa-7-fatia-4-problemas-outbox.md`, `etapa-7-fatia-5a-acesso-assistido-api.md` e `etapa-7-fatia-5b-telas-acesso-assistido.md`.

**Decidido com o usuário em 22/12/2026:** o Master vem antes da NF-e, porque a API fiscal ainda não foi escolhida.

## Fatia 1: entrada com segundo fator e lojas

Sem mudança de contrato, banco ou rotas (na API, só o log de requisição mudou, ver Limites): as telas usam o que as decisões 0002 e 0003 já deixaram na API.

| Tema | Decisão | Motivo |
|---|---|---|
| Aplicação | Next.js com exportação estática, porta 3003 em desenvolvimento, na base de `apps/painel`. | Separação da ARQUITETURA, seção 6. |
| Código comum | `@ecommerce/ui/painel` e `@ecommerce/ui/painel.css`: componentes, cliente da API, formatos, mensagens do Zod e estilos. No painel do lojista, os arquivos antigos viraram reexportações. | Uma versão só, sem mexer nas telas que já os importam. |
| Loja escolhida | O cliente do Master não tem `lerLoja`: `x-loja` nunca é enviado (com teste). | A equipe não age como lojista. |
| QR do segundo fator | Desenhado no navegador com `qrcode.react`, com a chave em texto ao lado. | O segredo não vai a nenhum serviço externo. |
| Pedido do segredo | Sai junto com o envio da senha, nunca num `useEffect`. | O modo estrito do React roda o efeito duas vezes, e o segundo segredo invalidaria o primeiro. |
| Erros na entrada | Só "Código incorreto." mantém a etapa entre os 401. Os outros 401 e o 403 voltam à senha, com a mensagem da API; 429 e falha de rede ficam na etapa. | A API usa 401 para tudo no código. Se a mensagem mudar lá, a tela volta à senha: incômodo, não falha de segurança. |
| Códigos de recuperação | Uma vez, só na memória da tela. Seguir exige marcar "Guardei os códigos"; até lá, fechar a página pede confirmação. | A API não os mostra de novo. |
| Permissões | Menu e botões saem de `permissoes` da sessão. | A API confere de novo em cada rota. |
| Sair | Se a API não confirmar, a tela mostra o erro e fica. | A sessão continuaria aberta. |
| Busca de lojas | Texto e página só no estado do React, nunca na URL da tela. | A busca pode ser um CPF, que ficaria no histórico do navegador. |
| Documento completo | Botão só quando o documento está mascarado (CPF). Some ao sair da tela. | Cada consulta fica auditada, e o CNPJ já aparece inteiro. |
| Ativar | Só a loja `pendente`, com confirmação. Desde a fatia 2, a rota recusa a suspensa (409). | Reativar tem rota, permissão e evento próprios. |

## Fatia 2: suspender e reativar loja

**Decidido com o usuário em 22/12/2026:** a vitrine inteira dá 404, inclusive a página do pedido; o motivo é obrigatório, de lista fixa, e só a equipe o vê; o dono recebe e-mail na suspensão e na reativação, sem o motivo.

| Tema | Decisão | Motivo |
|---|---|---|
| Rotas | `POST /master/lojas/:id/suspender` (com `motivo`) e `/reativar`, com a permissão `lojas.suspender`, só do administrador. | Separada de `lojas.ativar`. |
| Transições | `ativa` → `suspensa` → `ativa`. A pendente dá 409 nas duas. | Ela nem está no ar. |
| Repetição | Devolve a loja como está, sem novo evento e sem trocar o motivo. A linha é travada (`FOR UPDATE`). | Idempotência. |
| Banco | `suspensa_em` e `motivo_suspensao` em `tenants` (migração `0040_suspender_loja`), preenchidas só com a loja suspensa (CHECK). `ativada_em` não muda na reativação. | |
| Motivos | `falta_pagamento`, `violacao_termos`, `suspeita_fraude`, `pedido_lojista`, `outro`. | Um texto livre poderia trazer dado pessoal. |
| Onde o motivo aparece | `tenants`, respostas do Master e `auditoria_plataforma`. Nunca em `auditoria_loja`, evento, log ou e-mail. | `GET /painel/auditoria` devolve `dados` inteiro ao lojista. |
| O que continua | Webhooks, confirmação, expiração, conciliação, estornos já pedidos, rastreio e renovação do frete. O pedido aguardando pagamento é pago ou expira no prazo normal. | O dinheiro entrou, e a suspensão é reversível. Nada disso olha o status da loja. |
| Cache | Apagado depois do commit (`host:sub:<subdominio>` e `tenant:<id>:vitrine`) e de novo pelo worker (`InvalidacaoLojaConsumidor`). | Uma leitura simultânea poderia regravar `ativa` por até 300 s. |
| Painel do lojista | Uma tela única, "Loja suspensa.", com "Sair" e "Trocar loja". | Cada página abriria com erro. |

Os e-mails ao dono estão na decisão 0010.

### Limites da fatia 2

- Com o painel fechado, o lojista não envia pedidos já pagos nem devolve dinheiro. A equipe faz isso pelo acesso assistido (fatia 5a).
- Os links do pedido nos e-mails ao comprador dão 404 durante a suspensão.
- Os outros avisos ao lojista, como "pedido pago", continuam saindo, com links para o painel fechado.
- Uma compra que já passou pelo guard no instante da suspensão ainda é concluída.
- Com o Redis fora do ar, a vitrine pode seguir aberta até o cache vencer (até 300 s).
- Uma leitura que comece antes da suspensão e só grave depois da limpeza do worker regrava o cache antigo: até 300 s no endereço e 60 s nas páginas.
- Suspender, reativar e suspender de novo em menos de 12 h, com o provedor de e-mail fora do ar, manda dois avisos iguais ao dono.
- O e-mail não traz contato da plataforma: não há endereço de suporte configurado.
- O papel `app` consegue ler o motivo da própria loja em `tenants`; nenhuma rota do painel ou da vitrine o devolve.
- **Deploy:** migração, depois todos os workers, depois a API e as telas. Um worker antigo ignora os eventos novos: o e-mail não sai e o cache não é limpo de novo. A migração falha se houver loja suspensa à mão, sem data e motivo.

## Fatia 3a: equipe e primeiro administrador (API)

**Decidido com o usuário em 22/12/2026:** o link para definir a senha aparece uma vez na tela do administrador, que o entrega à pessoa, sem e-mail; as ações sobre a equipe pedem o código do aplicativo de quem age; 30 códigos errados no dia bloqueiam a conta até um link novo ser usado.

| Tema | Decisão | Motivo |
|---|---|---|
| Permissão | `equipe.gerir`, só do administrador, para ver e alterar. | Os outros papéis não precisam da lista. |
| Rotas | `GET` e `POST /master/equipe`; `POST /master/equipe/:id/papel`, `/desativar`, `/reativar` e `/link` (com `refazerSegundoFator`). Repetir papel, desativar ou reativar não muda nem audita de novo; `/link` sempre gera outro e revoga o anterior (409 para pessoa inativa). | Idempotência. |
| Usar o link | `POST /master/auth/definir-senha` grava a senha, tira o bloqueio, zera os limites e derruba as sessões. Libera o cadastro do segundo fator só se não houver um ativo. Usado, vencido, revogado ou de pessoa inativa: mesma resposta. | Uma regra serve à pessoa nova, à senha esquecida e ao segundo fator refeito. |
| Perdeu o celular | `refazerSegundoFator` apaga o aplicativo e os códigos, fecha o cadastro e gera o link. | Se só liberasse o cadastro, quem tivesse a senha vazada cadastraria o próprio aplicativo. |
| Quem altera quem | Ninguém altera a si mesmo. A transação trava os administradores ativos, em ordem de id, e confere de novo quem age. O id do caminho vai para minúsculas, e a checagem se repete com o id do banco. | Sempre sobra um administrador. Em maiúsculas, o mesmo id passaria pela comparação de texto. |
| Confirmação | Só o código do aplicativo, nunca o de recuperação, com os limites e a proteção contra repetição do login. Código recusado: 400 no campo `codigo`. | No Master, 401 leva à entrada. |
| Contagem do dia | No Redis, 24 h desde o primeiro erro, no login e nas confirmações. Um código repetido conta como errado. Entrar não zera. | Quem usa a conta todo dia apagaria os rastros do ataque. |
| Bloqueio | `segundo_fator_bloqueado_em` em `credenciais_equipe`. No login, 403 só depois da senha certa. | Sobrevive ao Redis, e a resposta não revela contas. |
| Guard da equipe | Recusa também a conta bloqueada ou com o segundo fator refeito e o link ainda não usado. | O comando não acessa o Redis: a sessão antiga ficaria lá. |
| Minha conta | `POST /master/auth/trocar-senha` (renova esta sessão, derruba as outras e revoga o link aberto) e `/codigos-recuperacao` (pede o aplicativo e troca todos). | |
| Auditoria | `equipe.criada`, `equipe.papel_alterado`, `equipe.desativada`, `equipe.reativada`, `equipe.link_gerado`, `equipe.link_usado`, `equipe.2fa_reiniciado`, `auth.2fa_bloqueado`, `auth.codigos_recuperacao_gerados`, `senha.alterada`. Só ids e papéis. | LGPD. |

### Comando do primeiro administrador

- Desenvolvimento: `pnpm --filter @ecommerce/api equipe:admin --nome "Nome" --email pessoa@exemplo.com --url-master http://localhost:3003`.
- Servidor: `docker exec -it <contêiner da API> node dist/infra/plataforma/primeiro-administrador/executar.js` com as mesmas opções. **Nunca `docker run`:** a saída dele, com o link, vai também para o log do contêiner.
- Usa só `PLATAFORMA_DATABASE_URL`. Cria apenas se não houver administrador ativo, com trava contra duas execuções simultâneas.
- `--recuperar --email …` refaz o acesso de um administrador que já existe: reativa, apaga o segundo fator e gera um link. Serve também quando o primeiro link venceu sem uso.
- Mostra o link só em terminal interativo; fora dele, recusa antes de gravar.

### Limites da fatia 3a

- Quem gera o link poderia usá-lo no lugar da pessoa. A auditoria mostra quem gerou, e o link da pessoa deixa de funcionar.
- No link só de senha, a senha antiga vale até ele ser usado, salvo com a conta bloqueada.
- Um administrador sozinho que troque de celular precisa do comando.
- Quem tem a senha de alguém da equipe consegue bloquear a conta errando códigos.
- Se o Redis falhar depois do commit de uma troca de senha, as outras sessões podem não cair na hora.
- Alguém com a senha antiga que já esteja na etapa de cadastro do aplicativo e confirme nos milissegundos entre o uso do link e a revogação das sessões cadastra o próprio aplicativo. Não entra, mas a pessoa precisa que o segundo fator seja refeito.
- Fora desta fatia: mudar nome ou e-mail, recadastrar o próprio segundo fator sem outro administrador e avisos por e-mail à equipe.
- **Deploy:** migração `0041` antes da API. Quem estiver entre a senha e o código no momento da troca entra de novo.

## Fatia 3b: telas da equipe e da conta

Sem mudança de contrato, banco ou API.

| Tema | Decisão | Motivo |
|---|---|---|
| Código comum | `FormularioSenha`, `SenhaPorLink` e a leitura do token foram de `apps/painel` para `@ecommerce/ui/painel`. O cliente da API e a saída são propriedades; o painel do lojista ficou com reexportações. | Uma versão só, sem mexer nas telas. |
| `/definir-senha#token=…` | O token sai da barra de endereço ao abrir e fica só na memória. Ao terminar, encerra a sessão do navegador e leva a `/entrar?senha=definida`, que sempre pede o login. | A sessão aberta ali pode ser de outra pessoa. |
| Telas da equipe | `/equipe`, `/equipe/nova` e `/equipe/detalhe?id=`, com menu e telas só para `equipe.gerir`. O detalhe sai da lista, sem rota nova. Na própria ficha não há ações, só o atalho para "Minha conta". | A API confere de novo. |
| Confirmação | `ConfirmacaoComCodigo`: a ação em dois passos com o campo do código. O código recusado fica no campo; os outros erros fecham a confirmação e aparecem no alto. "Voltar" apaga o código. | |
| Código recusado | A tela explica que cada código vale uma vez, inclusive o da entrada, e que é preciso esperar o próximo. | A API não diz se está errado ou repetido, e quem acabou de entrar tende a repetir o mesmo. |
| Link gerado | Endereço com a origem da página, botão "Copiar" e a validade. Fica só na memória e some ao sair da tela ou quando deixa de ser o link aberto (ex.: ao desativar a pessoa). | Aparece uma vez só. |
| Voltar do navegador | Link, segredo e códigos são apagados no `pagehide` (`useEsquecerAoSair`). | A cópia que o navegador guarda não pode tê-los. |
| `/conta` | Dados, troca de senha e novos códigos de recuperação, para todos os papéis. | |
| Sessão que não vale | O 403 de `GET /master/auth/sessao` também leva à entrada. | O guard responde 403 à conta desativada, bloqueada ou com o segundo fator refeito cuja sessão ainda esteja no Redis. |

### Limites da fatia 3b

- Quem perde o papel de administrador com a tela aberta continua vendo o menu "Equipe" até recarregar; a API recusa as ações.
- Se a resposta que traz o link ou os códigos se perder (queda de rede), é preciso gerar outros, com um código novo do aplicativo.
- Duas ações seguidas pedem códigos diferentes: a segunda espera até 30 segundos.
- Se a API não confirmar a saída depois de definir a senha pelo link, a sessão anterior deste navegador continua aberta: `/entrar` pede o login, mas abrir `/lojas` direto a usa.
- Sair de "Minha conta" pelo menu com os códigos novos na tela não pede confirmação: a tela avisa que os anteriores já não valem.
- O link copiado fica na área de transferência (e no histórico dela, se o sistema o guardar).

## Fatia 4: problemas do outbox

**Decidido com o usuário em 22/12/2026:** administrador e suporte veem e reenviam; só o administrador descarta; financeiro e somente leitura não veem a tela; um problema some em 30 dias, ou antes por descarte; o aviso de eventos parados antes da fila fica com o monitoramento.

Um evento do outbox tem 8 tentativas, em cerca de 4 minutos. Uma queda um pouco maior de um provedor já deixa eventos parados.

| Tema | Decisão | Motivo |
|---|---|---|
| Fonte da lista | Os `failed` da própria fila `eventos`. A fila `eventos-problema` deixou de existir. | Ela só copiava referências, e a cópia se perdia se o worker caísse no intervalo. |
| Prazo | `removeOnFail` de 30 dias (eram 7), na `criarFilaEventos`, usada pelo worker e pela API. | A limpeza é do BullMQ. Os dados do evento são só ids e valores pequenos. |
| Permissões | `eventos.reenviar` (ver e reenviar) e `eventos.descartar`. | |
| Rotas | `GET /master/eventos-problema`; `POST /master/eventos-problema/reenviar` e `/descartar`, com 1 a 50 ids. Respondem `feitos`, `ignorados` e `naoProcessados`. | Outra pessoa pode ter agido antes, e a fila pode cair no meio. |
| Reenviar | `job.retry('failed', { resetAttemptsMade: true })`: o mesmo job, com 8 tentativas novas. O malformado é ignorado. | Atômico e sem duplicar. Os consumidores já são idempotentes e conferem o estado. |
| Descartar | `job.remove()`, só com o job em `failed`. A linha continua em `outbox_eventos`. | |
| Ações simultâneas | Uma por vez, com `pg_try_advisory_xact_lock`; a segunda recebe 409. | `remove()` não confere o estado: apagaria o que outra pessoa acabou de reenviar. Esperar pela trava prenderia as poucas conexões do Master. |
| Motivo | Código tirado do `failedReason` por uma lista de formatos. Fora dela, `desconhecido`. | Uma mensagem de erro pode trazer dado pessoal. Os dados do evento e a pilha nunca saem na resposta. |
| Fila lenta ou sem resposta | Cada comando espera até 5 s, e a ação não começa outro evento depois de 10 s. Ela para, confirma a auditoria do que já fez e devolve o resto em `naoProcessados`. | A transação e a trava não podem ficar abertas sem fim. |
| Conexão da API com a fila | `autoResendUnfulfilledCommands: false`. | Se a conexão caísse, o descarte abandonado seria repetido na volta e poderia apagar um evento já reenviado. |
| Auditoria | `eventos.listados`, `evento.reenviado` e `evento.descartado` (alvo `evento:<id>`, com `tipo` e `loja_id`). | |
| Banco | Sem migração. O nome da loja vem de `tenants`, com o papel `plataforma`. | O papel `sistema` continua fora da API. |

### Limites da fatia 4

- Só a fila `eventos` aparece. Falhas de `emails`, `tarefas`, `conciliacao`, `renovacao-frete` e `imagens` ficam fora.
- Um evento parado antes da fila (publicador ou Redis fora do ar) não aparece.
- **Cobrança recusada em definitivo é refeita ao reenviar** (decidido com o usuário em 22/12/2026). O consumidor cancela o pagamento na recusa; no reenvio, o reabre e cobra com a mesma chave, que reencontra no provedor a cobrança já criada. Limites: só com o pedido aguardando pagamento e a mais de 3 minutos do fim da reserva; precisa de integração ativa, mas usa o provedor gravado no pagamento, mesmo que a loja tenha trocado de provedor; e a página do pedido que já mostrou a falha pode precisar ser recarregada. O comprador que viu a falha e fez outro pedido recebe também o código ou a fatura do primeiro, e pode pagar os dois.
- Reenviar tarde nem sempre tem efeito: pedido vencido não é cobrado, e e-mail fora do prazo não sai.
- O BullMQ só limpa os vencidos quando outro evento falha. Sem falha nova, um problema passa dos 30 dias.
- Os jobs que já estavam na fila antes do deploy mantêm o prazo de 7 dias, e a falha de um deles limpa a lista por esse prazo.
- Se o banco falhar durante a ação, as feitas valem sem as linhas de auditoria. O log da API guarda ação, evento e quem agiu.
- Um comando que chegue ao Redis e só execute depois dos 5 s vale sem auditoria. Se for um descarte e alguém reenviar o evento nesse intervalo, ele se perde da fila (a linha segue em `outbox_eventos`).
- Se o Redis perder os dados, a lista se perde. Os eventos continuam em `outbox_eventos`.
- A fila antiga `eventos-problema` pode sobrar no Redis, sem efeito.

## Fatia 5a: acesso assistido (API)

**Decidido com o usuário em 22/12/2026:** administrador e suporte entram e fazem tudo o que o dono faz, inclusive o que mexe em dinheiro (gateway, cancelamento de pedido pago, devolução, etiqueta); financeiro e somente leitura não entram; iniciar não pede o código do aplicativo; o lojista fica sabendo só pelo histórico da loja, sem nome da pessoa nem motivo, e sem e-mail.

| Tema | Decisão | Motivo |
|---|---|---|
| Rotas | `POST /master/lojas/:id/acesso-assistido` (`lojas.acessar`), `GET /painel/acesso-assistido` e `POST /painel/acesso-assistido/encerrar`. | |
| Sessão | Sem cookie novo: o da equipe, mais o cabeçalho `x-acesso-assistido` com o id do acesso e uma linha aberta em `acessos_assistidos` (migração `0042`). | O cookie da equipe é da API e já segue nas chamadas do painel. Sair do Master, trocar a senha, bloquear ou desativar a pessoa corta o acesso na hora. |
| Id do acesso | Não é segredo: sozinho não abre nada. | Pode ir na URL ao abrir o painel. |
| Com e sem cabeçalho | Com ele, só a sessão da equipe vale, mesmo que não valha (401). Sem ele, só a do lojista. | A pessoa pode ter as duas no mesmo navegador. |
| Uma loja só | A linha é lida com a loja do `x-loja` na transação (RLS), pelo id e pela pessoa. | O id de outra loja ou de outra pessoa não encontra nada. |
| Prazo | 60 minutos, sem renovação, além dos 30 de inatividade do Master. Um aberto por pessoa e loja: iniciar de novo encerra o anterior. | Lojas diferentes ficam abertas em abas diferentes, porque o cabeçalho é por aba. |
| Status da loja | Pendente, ativa ou suspensa. | A suspensa é a que mais precisa. |
| Permissões | As do dono, menos `avisos.receber`. As rotas `@SessaoLojista` (senha, sessão) recusam a equipe (403). | Preferência e senha são da pessoa. |
| Motivo | Lista fixa (`chamado`, `configuracao`, `investigacao`, `pedido_lojista`, `outro`) e número do chamado opcional. | Texto livre poderia trazer dado pessoal. |
| Auditoria da plataforma | Início, fim e cada requisição aceita (`acesso_assistido.requisicao`), inclusive leitura, gravada pelo guard antes de responder. Se não gravar, a requisição falha. As negadas ficam em `acesso.negado`. | Cobre rota nova sozinha. |
| Histórico da loja | Início, fim e `acesso_assistido.alteracao` em cada escrita com sucesso, como "equipe de suporte". Sem motivo nem id do acesso. | O catálogo quase não audita: sem isso, o lojista não veria a mudança. |
| Fim do acesso para a tela | 403 com `motivo: 'acesso_assistido_encerrado'`: vencido, encerrado, de outra loja ou de quem perdeu o papel. | A auditoria guarda o motivo real. |

### Limites da fatia 5a

- **Risco aceito:** uma sessão roubada de suporte ou administrador abre qualquer loja, com os dados dos clientes, e pode trocar o gateway de pagamento, sem confirmação por código. Restam os 30 minutos de inatividade, a auditoria e a restrição de acesso na borda.
- Escritas que já auditam geram duas linhas no histórico. Um `POST` que só consulta (cotar ou imprimir a etiqueta) também gera a linha de alteração.
- As linhas trazem a rota e o id do recurso do caminho. Criações e a edição em massa ficam sem os ids: para o preço mudado em massa, vê-se que houve alteração, não em quais variações.
- Cada requisição da equipe ao painel usa uma conexão do papel `plataforma` (as escritas, duas, uma depois da outra), a mesma reserva do Master. Com muita gente em paralelo, aumentar `DB_POOL_PLATAFORMA_MAX` (padrão 2), dentro da conta de conexões por réplica.
- Se a linha de alteração falhar, a mudança vale e fica só na auditoria da plataforma e no log.
- Uma requisição que já passou pelo guard termina, mesmo que o acesso seja encerrado nesse instante.
- Um acesso que vence sozinho não gera linha de fim; o prazo está em `acessos_assistidos`.
- Conectar o Melhor Envio exige a conta do lojista: a equipe configura e testa, mas a autorização é dele.
- Aviso de conflito em edição simultânea: só onde já existe (aparência).
- **Jurídico, sem decisão no código:** base contratual para a equipe ver dados dos clientes e agir no dinheiro da loja, e prazo de guarda destes registros.
- **Deploy:** migração `0042` e `MASTER_ORIGINS` antes da API.

## Fatia 5b: telas do acesso assistido

**Decidido com o usuário em 22/12/2026:** no acesso assistido, "Conectar" do Melhor Envio continua disponível, com aviso sobre a conta errada.

| Tema | Decisão | Motivo |
|---|---|---|
| Abrir o painel | "Acessar painel" no detalhe da loja, com motivo e chamado. A aba abre em branco no clique, sem `opener`, e segue para o painel depois da resposta. Aba bloqueada: erro, sem criar acesso. API com erro: a aba fecha. | Aberta depois da resposta, o navegador a bloquearia. |
| Endereço | `NEXT_PUBLIC_PAINEL_URL` + `/acesso-assistido#loja=…&acesso=…`, apagado da barra ao abrir. | O fragmento não vai a servidor nem a log. |
| Entrada | Confere com `GET /painel/acesso-assistido` antes de guardar qualquer coisa. | Um link ruim não altera a aba. |
| Estado na aba | `painel.acesso` no `sessionStorage`, com acesso e loja juntos. Com ele, `painel.loja`, `?loja=` e a sessão de lojista não valem. | Loja e acesso não se separam. |
| Chamadas atrasadas | O acesso fica também na memória da página, até ela recarregar. | Sem o cabeçalho, valeriam como a sessão de lojista da mesma pessoa. |
| Fim | 401, 403 `acesso_assistido_encerrado`, tempo esgotado ou "Encerrar": apaga o estado e recarrega em `/acesso-assistido/fim`, nunca em `/entrar`. A marca `painel.acesso_fim` mantém a aba ali, mesmo com "voltar", até a pessoa escolher "Usar esta aba como lojista". | `/entrar` é o login do lojista. |
| Tempo | `restanteSegundos`, calculado pelo banco. A faixa conta a partir dele e avisa nos 5 minutos finais. | O relógio do computador pode estar errado. |
| Telas | Faixa fixa no topo, no lugar de "Trocar loja", "Minha conta" e "Sair". `/conta` só mostra um aviso. | Senha e avisos são de cada pessoa. |

### Histórico do lojista

**Decidido com o usuário em 22/12/2026:** histórico completo, em páginas, com filtro por autor; as pessoas da loja aparecem com o nome, e a equipe continua só como "Equipe de suporte".

| Tema | Decisão | Motivo |
|---|---|---|
| Rota | `GET /painel/auditoria` com `pagina`, `porPagina` e `autor`; ordem por `criado_em` e `id`. | Linhas da mesma transação têm a mesma data. |
| Nomes | `autorNome`, pela função `pessoas_da_loja()` (migração `0043`), `SECURITY DEFINER` e sem parâmetros: usa a loja da transação e devolve só id e nome. Só o papel `app` executa. | O `app` não lê `usuarios_lojista`, e nenhum erro da API consegue pedir outra loja. |
| Ações | `ACOES_HISTORICO_LOJA` no contrato, exigida por `registrarAuditoriaLoja`. Na resposta, `acao` segue `string`. | Ação nova sem texto na tela vira erro de TypeScript; registros antigos continuam legíveis. |
| Tela | `/historico`, com `auditoria.ler`. A alteração da equipe mostra a área ("Alteração em Produtos"), nunca a rota. Link só para pedido e produto. Nenhum outro campo de `dados` aparece. | |

### Limites da fatia 5b

- Abrir um link em nova aba pode não levar o acesso, conforme o navegador: a aba nova pede o login do lojista ou, se a pessoa já tiver sessão de lojista, abre como lojista, sem a faixa.
- Quando o tempo acaba, o que não foi salvo se perde.
- Fechar a aba sem "Encerrar" deixa o acesso aberto até vencer ou até a pessoa sair do Master.
- Escritas que já auditam aparecem duas vezes no histórico (limite da 5a).
- Quem saiu da loja aparece como "Pessoa sem acesso à loja hoje".
- Um registro novo durante a leitura empurra os outros, e um deles pode se repetir na página seguinte.
- O filtro por autor não tem índice próprio, e o total conta todas as linhas: rever se o histórico de uma loja ficar muito grande.
- **Deploy:** migração `0043`, API, painel e, por último, o Master, com `NEXT_PUBLIC_PAINEL_URL` no build. A resposta de `GET /painel/auditoria` mudou, mas nenhuma tela a usava.

## Limites

- **Produção (painel do lojista):** desde a fatia 5b ele também opera com a sessão da equipe. Enviar na borda os mesmos cabeçalhos exigidos do Master no item seguinte, exceto a restrição de acesso; o `connect-src` dele inclui também o armazenamento das imagens.
- **Produção:** publicar o Master só com restrição de acesso na borda (Cloudflare Access ou IP) e com os cabeçalhos que a exportação estática não envia: CSP com `frame-ancestors 'none'` e `connect-src` só da API, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff` e HSTS.
- **Origens da API (resolvido na fatia 5a):** `MASTER_ORIGINS` vale só para `/master/*`, e `CORS_ORIGINS`, para as outras rotas. A mesma origem nas duas impede a subida. A escolha é pela rota que o Fastify encontrou, não pela URL: `/%6Daster/...` chega à mesma rota. Assim, um XSS no painel, aberto no navegador de alguém da equipe com sessão no Master, não lê as respostas nem escreve nas rotas do Master (um GET ainda chega, sem devolver nada à página). **Deploy:** definir `MASTER_ORIGINS` e tirar a origem do Master de `CORS_ORIGINS` junto com a API nova; sem isso, o Master para.
- O detalhe não mostra o dono nem se o convite foi usado: a API não devolve isso.
- A busca não sobrevive a abrir uma loja e voltar, consequência de não ir para a URL.
- A busca vai para a API na query string de `GET /master/lojas`, contrato da decisão 0002. Desde esta fatia, o log de requisição da API guarda só o caminho, sem a consulta, em todas as rotas. Os logs da borda também não podem guardar a consulta.
- Os códigos de recuperação se perdem se a resposta da confirmação não chegar (queda de rede) ou se a pessoa fechar a tela depois de aceitar o aviso. O cadastro vale, e ela entra pelo aplicativo; códigos novos saem em "Minha conta" (fatia 3b).
