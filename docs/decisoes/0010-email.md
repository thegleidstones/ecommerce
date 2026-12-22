# 0010: E-mail transacional (Resend)

Data: 21/12/2026. Situação: **Decidido e concluído** (etapa 6, fatia 1 feita em 21/12/2026, 2a, 2b, 2c, 3a, 3b, 4a, 4b e 4c em 22/12/2026). Planos: `docs/planos/etapa-6-fatia-1-email.md`, `etapa-6-fatia-2a-emails-entrega.md`, `etapa-6-fatia-2b-contato-loja.md`, `etapa-6-fatia-2c-webhook-resend.md`, `etapa-6-fatia-3a-convite-dono.md`, `etapa-6-fatia-3b-senha.md` e `etapa-6-fatia-4-avisos-lojista.md`. Integração: `docs/integracoes/resend.md`.

**Decidido com o usuário em 21/12/2026:** a etapa seguinte ao frete é o e-mail transacional; o provedor é o **Resend**, trocável; a primeira fatia traz "pedido recebido" e "pagamento confirmado" ao comprador.

Diferente do pagamento e do frete, o provedor é **da plataforma**, não de cada loja: uma conta, uma chave e um domínio de envio.

## Fatia 1: base e e-mails do pedido

| Tema                  | Decisão                                                                                                                                                | Motivo                                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| Gatilho do "recebido" | `pagamento.criado`, não `pedido.criado`.                                                                                                               | Só aí existem o código Pix e a fatura do cartão, que vão no e-mail.                                                             |
| Gatilho do "pago"     | `pedido.pago`.                                                                                                                                         | Já é gravado por `PedidosService.transicionar`, inclusive no pagamento tardio.                                                  |
| Isolamento            | Fila própria `emails`. O consumidor do outbox só enfileira, e é o último da lista.                                                                     | O Resend fora do ar não atrasa pagamento nem frete.                                                                             |
| Não repetir           | Tabela `emails_pedido` (migração `0029_emails_pedido`), uma linha por loja, pedido e tipo. O id dela é a `Idempotency-Key`.                            | A chave do Resend vale 24 h; a linha cobre o resto.                                                                             |
| Prazo                 | "Recebido" só com o pedido aguardando e a cobrança no prazo; "pago" até 12 h depois de `pago_em`.                                                      | Com as 6 h de repetição, fica dentro das 24 h da chave, e não dispara e-mail de pedido antigo.                                  |
| Repetição             | 12 tentativas, de 10 s em diante, dobrando (cerca de 6 h). No fim, `falhou`. Recusa definitiva (400, 401, 403, 422) vira `falhou` na hora.             | Não há reenvio manual nesta fatia.                                                                                              |
| Conteúdo              | Itens, frete, total, prazo, código Pix ou botão da fatura. Sem nome, CPF, telefone ou endereço do comprador.                                           | Menos dado pessoal no provedor. O nome é texto livre: um robô poderia usá-lo para mandar golpe a terceiros com o nosso domínio. |
| Abuso                 | No máximo 5 "recebidos" por destinatário e loja em 24 h, conferido com trava no banco. O sufixo `+algo` do endereço não conta como outro destinatário. | Alguém pode informar o e-mail de outra pessoa no checkout. Soma-se ao Turnstile.                                                |
| Remetente             | `"<nome da loja>" <EMAIL_REMETENTE>`, num domínio da plataforma. O nome perde quebras de linha, aspas, `<`, `>` e caracteres invisíveis.               | O lojista não configura DNS.                                                                                                    |
| Link do pedido        | Não vai no e-mail. O texto diz para abrir a página no mesmo navegador.                                                                                 | A página exige o cookie do carrinho. Link assinado é decisão à parte.                                                           |
| Resposta              | **Substituída na 2b.** Sem `Reply-To`; o texto avisa que o e-mail não recebe respostas.                                                                                       | O único e-mail da loja no banco é o do remetente do frete, informado para outro fim.                                            |
| Destinatário          | Relido do pedido sob RLS; nunca em `emails_pedido`, na fila, no log ou em erro.                                                                        | A mensagem de erro do Resend pode repeti-lo: só o status e o nome do erro são registrados.                                      |
| Falso                 | `EMAIL_PROVEDOR=falso` é o padrão e não envia. O worker o recusa em produção sem `PERMITIR_ADAPTADORES_FALSOS`.                                        | Igual aos outros adaptadores.                                                                                                   |

## Fatia 2a: enviado, entregue e expirado

**Decidido com o usuário em 21/12/2026:** a fatia 2 vira três (2a, 2b e 2c); o "expirado" sai para Pix e cartão, só a quem recebeu o "recebido".

| Tema | Decisão | Motivo |
|---|---|---|
| Gatilhos | `pedido.expirado`, `envio.postado` e `envio.entregue`. Os dois últimos são novos (decisão 0009), gravados na transação que muda o envio. | O rastreio só gravava auditoria. |
| Prazo | 12 h desde o fato: `encerrado_em`, `postado_em` ou `entregue_em`. Sem data, conta como vencido. | Mesma regra do "pago". Envios anteriores à migração `0030_emails_entrega` não geram e-mail. |
| Estado do envio | "Enviado" só com o envio em `postado`; "entregue" só em `entregue`. | Se a entrega chegar antes, o "enviado" vira `ignorado`. |
| Não entregue | Sem e-mail ao comprador. | O lojista precisa agir antes (fatia 4). |
| Vários volumes | Um "enviado" por pedido, na primeira postagem, e um "entregue", quando todos chegam. Com volume por postar ou cancelado, o texto diz que é uma parte. | A linha é única por pedido e tipo. |
| Condições do "expirado" | Pedido ainda expirado, "recebido" em `enviado` e nenhum pagamento aprovado ou estornado. | Herda o teto por destinatário e não diz "expirou" a quem já pagou (pagamento tardio sem saldo). |
| Texto do "expirado" | Não usar mais o código Pix ou a fatura; se já pagou, não pagar de novo e esperar a confirmação. Não afirma que nada foi cobrado. | O pedido pode expirar sem resposta do provedor. |
| Rastreio no e-mail | Transportadora, códigos e links, os mesmos da página do pedido (`envioDoComprador`). Nada de nome, CPF, telefone ou endereço. | Mantém a regra da fatia 1. |

## Fatia 2b: e-mail de contato da loja

**Decidido com o usuário:** em 21/12/2026, o contato é um campo novo e opcional, e não o e-mail do remetente do frete; em 22/12/2026, ele aparece no rodapé da loja e na página do pedido, e dono e gerente o editam.

| Tema | Decisão | Motivo |
|---|---|---|
| Onde fica | Tabela `contato_loja` (migração `0031_contato_loja`), uma linha por loja. Sem linha ou com `email` nulo: sem contato. | O papel `app` só lê `tenants`; abrir escrita ali exporia o status e o subdomínio. |
| Rotas | `GET` e `PUT /painel/loja/contato`, com `{ email }`; `null` limpa. Repetir o valor não grava nada. | |
| Permissão | `loja.editar` (dono e gerente) para alterar; `loja.ler` para ler. | O endereço já é público. |
| Site | `emailContato` em `GET /vitrine/loja`. O evento `loja.contato_alterado` apaga o cache da vitrine. | Mesmo caminho de `tema.publicado`. |
| E-mail | `Reply-To` só com o endereço, nos cinco tipos, e o rodapé diz que dá para responder. | Sem o nome da loja, não há texto livre no cabeçalho. |
| Sem contato | Sem `Reply-To`; o e-mail diz só que não recebe respostas, e o site não mostra nada. | O texto antigo mandava usar "os contatos do site", que não existiam. |
| Evento, auditoria e log | Nunca levam o endereço. A auditoria diz `definido`, `alterado` ou `removido`. | Pode ser um e-mail pessoal. |

## Fatia 2c: devolução e reclamação

**Decidido com o usuário em 22/12/2026.** O Resend avisa por webhook quando o e-mail volta ou é marcado como spam, e o detalhe do pedido sugere o telefone.

| Tema | Decisão | Motivo |
|---|---|---|
| Achar o e-mail | O envio leva duas etiquetas (`tags`): a loja e o id em `emails_pedido`. O aviso só vale se a linha existe na loja (RLS) e o `id_externo` é o mesmo ou nulo. | O webhook é um por conta, sem loja no caminho. Mesmo desenho do Melhor Envio. |
| Assinatura | Formato do Svix, com `node:crypto`, antes de tudo. Tolerância de 5 min. Inválida: 401, e 429 depois de 30 por IP em 15 min. | Poucas linhas, sem dependência nova. |
| Sem o segredo | `RESEND_SEGREDO_WEBHOOK` é opcional e só da API; sem ele, 404. | A API sobe sem conta no Resend. |
| Devolução (`email.bounced`) | `devolvido`. `Transient` e `Temporary` são ignorados. Com `Suppressed` ou `OnAccountSuppressionList`, `bloqueado`. | A passageira ainda pode ser entregue. A suprimida nem foi tentada. |
| Reclamação (`email.complained`) | `reclamado`. Nenhum aviso posterior a troca. | É o aviso mais grave. |
| Supressão (`email.suppressed`) | `bloqueado`. A tela não diz a causa. | O bloqueio pode ter vindo de outra loja. |
| Onde fica | `entrega` e `entrega_em` em `emails_pedido` (migração `0032_emails_devolucao`), na transação que grava `webhooks_recebidos`, sem repetir pelo `svix-id`. | `estado` continua dizendo só o que houve no envio. |
| Dado pessoal | Do aviso são lidos só o tipo, os ids e o tipo da devolução. Destinatário, assunto e mensagem nunca vão ao banco nem ao log. | |
| No painel | `cliente.emailProblema` no detalhe do pedido: `reclamado` primeiro, depois o aviso mais recente. | |
| Bloqueio nosso | Nenhum: os e-mails seguintes do pedido continuam sendo pedidos ao Resend. | Ele já suprime o endereço. |

**Exceção registrada** à regra "confirma o estado real na API do provedor": o aviso é gravado sem consulta. Ele só informa o lojista, não muda o pedido, e a chave de API é só de envio e fica no worker.

## Fatia 3a: convite do dono

**Decidido com o usuário em 22/12/2026:** o link do convite vai só por e-mail e sai da resposta do Master.

| Tema | Decisão | Motivo |
|---|---|---|
| Token do link | HMAC do id do convite, com subchave da `CHAVE_SEGREDOS` (`infra/auth/token-link.ts`). O banco continua guardando só o SHA-256. | API e worker chegam ao mesmo valor, e ele não passa pelo outbox nem pelo Redis. |
| Gatilho | Evento `convite.criado`, só com o id, na transação do convite. Consumidor `email-convite`, tarefa `enviar-email-convite` na fila `emails`. | |
| Destinatário | Função `convite_para_envio(loja, id, hash)` (migração `0033_convite_envio`), executável só pelo papel `sistema`, que só existe no worker. Só responde com o convite aberto, no prazo, da loja do job e com o hash certo. | O papel `app` continua sem ler e-mail de usuário (0003). |
| Não repetir | Sem tabela: o id do convite é a `Idempotency-Key`. O desfecho vai ao log, só com o id. | Há um e-mail por convite. |
| Remetente | `"<EMAIL_NOME_PLATAFORMA>" <EMAIL_REMETENTE>`, sem `Reply-To`. | O e-mail é da plataforma, não da loja. |
| Endereço do link | `PAINEL_URL`, obrigatória no worker e https em produção com o Resend. | O link leva o token. |
| Etiquetas | Nenhuma: o webhook ignora a devolução. | Não há linha onde gravar. |
| Tela | `/definir-senha` tira o convite da barra de endereço ao abrir e, no sucesso, encerra a sessão que houver no navegador. `/entrar` sempre pede o login depois disso, mesmo se o encerramento falhar. | O navegador pode estar com a conta de outra pessoa. |

## Fatia 3b: senha do lojista

**Decidido com o usuário em 22/12/2026:** a fatia inclui a troca logado; um e-mail avisa que a senha foi alterada; o link vale 1 hora. As regras de senha, sessão e limites estão na decisão 0003.

| Tema | Decisão | Motivo |
|---|---|---|
| Gatilhos | `senha.redefinicao_solicitada` (agregado: o link) e `senha.alterada` (agregado: o usuário), gravados pelas funções do banco na transação do dado. Consumidor `email-senha`, tarefas `enviar-email-redefinicao` e `enviar-email-senha-alterada`, só com ids. | |
| Token do link | Como no convite, com outra subchave (`link-redefinicao`). | Um token de convite não serve aqui, nem o contrário. |
| Destinatários | `redefinicao_para_envio(loja, id, hash)` e `senha_alterada_para_envio(loja, usuario)` (migração `0034_redefinicao_senha`), só para o papel `sistema`. O usuário precisa ser membro da loja do job. | Mesmo desenho da 3a. |
| Prazos | O link só sai aberto e no prazo; o aviso, até 12 h depois da troca. | Mesma regra dos outros e-mails. |
| Não repetir | `Idempotency-Key`: o id do link ou o do evento. | |
| Textos | Sem o nome do usuário nem o da loja. O aviso não tem link: manda abrir o painel. | Não ensina a clicar em aviso falso. |
| Convite | Criar a primeira senha não gera aviso. | |
| Envio | `EnvioPlataforma` reúne o que o convite e estes e-mails têm em comum: remetente, sem resposta, sem etiquetas e desfecho só no log. | |

## Fatia 4a: avisos de pagamento ao lojista

**Decidido com o usuário em 22/12/2026:** dono e gerente recebem todos os avisos. "Pedido pago" vem ligado e cada pessoa pode desligar o seu (fatia 4c); os avisos de problema sempre saem.

| Aviso | Evento | Sai se |
|---|---|---|
| `pedido_pago` | `pedido.pago` | Pedido ainda `pago`, com pagamento aprovado, sem divergência e sem contestação aberta |
| `pagamento_divergente` | `pagamento.divergente` | Divergência marcada e pagamento ainda não estornado (nem pelo painel, nem no provedor) |
| `contestacao_aberta` | `pagamento.contestado` | Contestação ainda `aberta` |
| `contestacao_encerrada` | `pagamento.contestacao_encerrada` | `ganha`, com o pagamento ainda aprovado, ou `perdida`; o texto muda |
| `estornado_fora` | `pagamento.estornado` com `origem: 'provedor'` | `estornado_fora_em` preenchida |

| Tema | Decisão | Motivo |
|---|---|---|
| Destinatários | Permissão `avisos.receber` (dono e gerente). O consumidor `email-aviso` lê `membros_loja` sob RLS e enfileira uma tarefa `enviar-email-aviso` por pessoa, só com ids. | Ninguém vê o endereço dos outros, e a falha de um não repete o envio aos demais. |
| Endereço | `membro_para_aviso(loja, usuario)` (migração `0036_membro_para_aviso`), só para o papel `sistema`. Devolve o e-mail e o papel, e a permissão é conferida de novo no envio. | Mesmo desenho da 3a. Quem saiu da loja ou perdeu o papel não recebe. |
| Sem senha criada | Não recebe. | Um e-mail digitado errado no cadastro receberia dados de vendas. |
| Prazo | Até 12 h depois do fato, relido no banco. | Mesma regra dos outros e-mails. |
| Não repetir | Sem tabela. `Idempotency-Key`: id do evento e id da pessoa. | Igual ao convite e à senha. |
| Remetente | A plataforma, sem `Reply-To` (`EnvioPlataforma`). O nome da loja vai no assunto e no corpo. | Quem recebe pode ter várias lojas. |
| Conteúdo | Número do pedido, valor, o que houve, o que fazer e um botão. Nada do comprador. O texto é o mesmo para os dois papéis e diz quando só o dono resolve. | Regra da fatia 1. |
| Link | `/pedidos/detalhe?id=<pedido>&loja=<loja>`. | O painel lê `loja` desde a 4c: numa aba nova, ele não sabe qual loja abrir. |

## Fatia 4b: avisos de devolução, etiqueta, entrega e frete

Mesmas regras da 4a (pessoas, endereço, prazo, remetente e conteúdo). São eventos novos no outbox, gravados na transação que muda o estado, só com ids. Sem migração.

| Aviso | Evento | Um por | Sai se |
|---|---|---|---|
| `estorno_falhou` | `pagamento.estorno_falhou` | Pedido de devolução | Devolução ainda `falhou`, pagamento aprovado e sem contestação aberta (com ela, o painel não deixa tentar de novo) |
| `etiqueta_falhou` | `envio.falhou` | Pedido de compra da etiqueta, mais um se a etiqueta for cancelada por fora | Envio ainda `falhou` |
| `nao_entregue` | `envio.nao_entregue` | Envio | Envio ainda `nao_entregue` |
| `frete_desconectado` | `integracao.reautorizar` | Recusa da renovação | Integração ainda com `reautorizar` |

| Tema | Decisão | Motivo |
|---|---|---|
| Cancelamento recusado | O envio que volta a `falhou` não gera outro aviso. | É a mesma falha de compra. |
| Motivo da falha | O e-mail não traz: manda ver na página do pedido. | O que fazer depende do código e das outras etiquetas, regra que já está no painel. |
| Link do frete | `/integracoes?loja=<loja>`. O texto diz que só o dono resolve e que é preciso conectar, testar e ativar (reconectar desativa o frete). | O aviso é da loja, não de um pedido. |

## Fatia 4c: desligar o pedido pago e abrir a loja certa

| Tema | Decisão | Motivo |
|---|---|---|
| Preferência | Coluna `avisar_pedido_pago` em `membros_loja` (migração `0037_aviso_pedido_pago`), ligada por padrão. Vale para a pessoa naquela loja. | A tabela já tem RLS e uma linha por pessoa e loja. |
| Rotas | `GET` e `PUT /painel/conta/avisos`, com `avisos.receber`. A pessoa e a loja vêm do contexto, nunca do corpo. Sem auditoria. | É preferência pessoal. |
| Envio | O consumidor não enfileira `pedido_pago` para quem desligou. Os avisos de problema sempre saem. | Eles têm prazo ou custam dinheiro. |
| Tela | "Avisos por e-mail" em Minha conta, só para dono e gerente, com o nome da loja. | A escolha vale para a loja aberta. |
| Loja do link | `?loja=` escolhe a loja em qualquer tela do painel, à frente da escolhida antes na aba, só se a pessoa tiver acesso a ela. Senão, é ignorado. | A API confere de novo. |
| Volta após entrar | Sem sessão ou sem loja escolhida, a página atual (sem o fragmento, onde vão os tokens) fica no `sessionStorage` e abre depois do login. "Sair" e "Trocar loja" limpam. Só caminhos do próprio painel. | O link do e-mail leva ao pedido, não aos produtos. |
| Voltar do navegador | Uma tela restaurada da memória do navegador recarrega. | Ela mostraria uma loja com outra já escolhida na aba, e o que se salvasse iria para a outra. |

## Loja suspensa e reativada (etapa 7, fatia 2)

Mesmas regras da 4a, com estas diferenças. Decisão da suspensão em `0011-painel-master.md`.

| Aviso | Evento | Sai se |
|---|---|---|
| `loja_suspensa` | `loja.suspensa` | Loja ainda `suspensa` |
| `loja_reativada` | `loja.reativada` | Loja ainda `ativa` |

| Tema | Decisão | Motivo |
|---|---|---|
| Quem recebe | Só o `dono` (`recebeAviso`), conferido ao enfileirar e no envio. Não dá para desligar. | É assunto do dono com a plataforma. |
| Prazo | 12 h a partir de `outbox_eventos.criado_em`, lido pelo id do evento e pela loja. | A reativação não fica gravada na loja. |
| Conteúdo | Sem o motivo. A suspensão não tem botão; a reativação leva aos pedidos. | Só a equipe vê o motivo, e o painel está fechado. |

## Pedido cancelado (etapa 5, fatia 9b)

| Tema | Decisão | Motivo |
|---|---|---|
| Gatilho | `pedido.cancelado`, tipo `pedido_cancelado` (migração `0039_email_pedido_cancelado`). | O evento já sai de `PedidosService.transicionar`. |
| Condições | Pedido `cancelado`, com `pago_em`, até 12 h depois de `encerrado_em`. | Pedido cancelado sem pagamento não gera e-mail. |
| Texto | A devolução do total foi pedida, sem data; no cartão, até 10 dias úteis para aparecer na fatura. Se o dinheiro já tinha voltado, diz só isso. | A devolução ainda pode falhar no provedor. |
| Corpo estável | O texto sai da divergência `pedido_cancelado`, e não do status do pagamento. | O worker pode concluir a devolução entre duas tentativas, e a repetição precisa mandar o mesmo corpo. |

## Consequências e limites conhecidos

- **Deploy do "cancelado":** migração, depois todos os workers. Um worker antigo ignora o evento, e aquele e-mail não sai.

- **Aviso já na fila (4c):** quem desliga o pedido pago ainda pode receber os que já estavam na fila, até 12 h depois da venda.
- **Deploy da 4c:** migração, depois todos os workers, depois a API e o painel. O worker novo lê a coluna: sem a migração, nenhum aviso sai.
- **Data do fato (4b):** devolução, etiqueta e não entrega usam o `updated_at` da linha, que outras gravações também mudam (o rastreio diário, por exemplo). Um job parado por mais de 12 h pode sair atrasado, mas só se a condição ainda valer.
- **Frete desativado (4b):** o aviso de Melhor Envio desconectado sai também se a loja o desativou sem desconectar. A conexão ainda serve ao rastreio dos envios já postados.
- **Segundo volume não entregue (4b):** o aviso é um por envio, mesmo que outro volume falhe dias depois.
- **Deploy da 4b:** trocar todos os workers juntos. Um worker antigo descarta os eventos e jobs novos.
- **Aviso que volta (4a):** se o aviso é devolvido ou o endereço está bloqueado no Resend, ninguém é alertado. Ele sai sem etiqueta, e o webhook o ignora.
- **Cota do Resend (4a):** cada venda gera um e-mail a mais por dono e gerente. Conferir a cota do plano antes dos pilotos.
- **Deploy da 4a:** migração, depois todos os workers, depois a API e o painel. Um worker antigo descarta os jobs novos.

- **E-mails provocados por terceiros (3b):** quem conhece o e-mail de um lojista pode fazer chegar até 3 links por hora a ele.
- **Redis fora do ar na troca (3b):** se ele cair entre a troca e a revogação, as sessões antigas continuam abertas, e a resposta é erro.
- **Bloqueio e senha (3b):** um lojista na lista de bloqueio do Resend não recebe o link. A equipe precisa liberar o endereço no painel do Resend.
- **Deploy da 3b:** migração, depois todos os workers, depois a API e o painel. Um worker antigo descarta os eventos novos.

- **Convite sem e-mail real (3a):** com `EMAIL_PROVEDOR=falso`, o link não aparece em lugar nenhum. No desenvolvimento, usar `demo:resend`. Os pilotos dependem da conta no Resend.
- **Convite que volta (3a):** ninguém é avisado. Fica para as telas do Master.
- **Bloqueio e convite (3a):** um dono que esteja na lista de bloqueio do Resend não recebe o convite. A equipe precisa liberar o endereço no painel do Resend.
- **Trocar a `CHAVE_SEGREDOS` (3a)** impede o envio dos convites ainda na fila; os já enviados continuam valendo. A saída é gerar outro convite.
- **Deploy da 3a:** migração, depois todos os workers (com `PAINEL_URL` e, com o Resend, `EMAIL_NOME_PLATAFORMA`), depois a API. Um worker antigo descarta o evento novo, e aquele convite não sai.

- **Bloqueio vale para a conta toda (2c):** depois de uma devolução definitiva ou reclamação, o Resend não entrega mais àquele endereço em nenhuma loja da plataforma. Só se desfaz no painel do Resend.
- **E-mails anteriores à 2c:** saíram sem etiqueta, e o aviso deles é ignorado.
- **Deploy da 2c:** migração, depois API e worker. O job que já tinha tentado enviar e repete com o worker novo muda o corpo (ganha as etiquetas): se o primeiro envio deu certo, o Resend responde 409 `invalid_idempotent_request`, tratado como enviado.
- **Contato não confirmado (2b):** um erro de digitação manda as respostas do comprador, com os dados do pedido citados, para outra pessoa. O painel mostra o endereço salvo; confirmar por e-mail depende da fatia 3.
- **Resposta chega ao lojista (2b):** um golpe com o nosso domínio passa a ter canal de volta. Reforça a condição, abaixo, para liberar o autocadastro de lojas.
- **Contato que o Resend recuse (2b):** os e-mails daquela loja virariam `falhou` (422). O formato conferido no contrato torna isso improvável.
- **Robôs de spam (2b):** o endereço fica público no site.
- **Cloudflare (2b):** a proteção que esconde e-mails (Email Address Obfuscation) reescreve o link e depende de um script que a CSP da loja pode bloquear. Conferir e desligar na zona das lojas antes dos pilotos.
- **Deploy da 2b:** migração antes da API e do worker. Loja e API podem estar em versões diferentes.
- **Atraso do "enviado":** sem o webhook do Melhor Envio, a postagem só é vista na varredura diária.
- **Teto efetivo de 10 mensagens:** quem usa o e-mail de outra pessoa sem pagar gera até 5 "recebidos" e 5 "expirados" por loja em 24 h. O teto global por destinatário (abaixo) deve contar os dois tipos.
- **"Expirado" perdido com o "recebido" sem resposta:** se o Resend aceitou o "recebido", a resposta se perdeu e o pedido expirou antes da repetição, os dois ficam `ignorado`, e o comprador não é avisado do prazo. Erra para o lado de não mandar e-mail a mais.
- **Código de volume ainda não postado:** se o provedor já deu o código, ele aparece no e-mail parcial, como na página do pedido, ainda sem movimento.
- **Volumes seguintes sem aviso:** só a primeira postagem gera e-mail; os outros códigos aparecem na página do pedido.
- **Deploy da 2a:** um worker antigo recusa o job com tipo novo e aquele e-mail se perde. Trocar todos os workers juntos (ainda não há produção).
- **Chave de API recusada:** os e-mails desse período viram `falhou` e não são reenviados. O log traz erro com `status` 401 ou 403. Falta alerta (etapa de observabilidade).
- **`ignorado` depois de envio com resposta perdida:** se o e-mail saiu, a resposta se perdeu e o pedido foi pago antes da repetição, a linha fica `ignorado` com o e-mail entregue. O comprador não é afetado.
- **`EMAILS_LIGADOS=nao`:** a fila acumula. Ao religar, o que passou do prazo é ignorado.
- **Teto só por loja e sem os pontos do Gmail:** `v.itima@gmail.com` conta como outro endereço, e cada loja tem o seu teto. Antes de abrir para muitas lojas, somar um teto global por destinatário (HMAC no Redis).
- **Texto do lojista sai com o nosso domínio:** uma loja ou produto com nome enganoso ("Banco X", "acesse golpe.com") sairia autenticado. Condição para liberar o autocadastro de lojas: revisar o nome da loja ou assinar "Loja X via Plataforma", e neutralizar endereços nos nomes.
- **Entrega não confirmada:** `enviado` quer dizer aceito pelo Resend. Devolução e reclamação chegam pelo webhook (2c), se ele estiver cadastrado; a entrega em si não é registrada.

## Próximas fatias

Nenhuma: a etapa 6 do e-mail transacional termina na 4c. O próximo item do roteiro (`docs/planos/etapa-5-pagamentos-frete-fiscal.md`) é cancelar pedido pago, feito em 22/12/2026 (etapa 5, fatias 9a e 9b).

## Dúvidas para o jurídico

O e-mail do comprador, os itens do pedido e o código de rastreio passam pelo Resend, empresa fora do Brasil. Conferir o aviso de privacidade, o contrato de operador e a base para a transferência internacional (LGPD).

**Contato no site (2b):** o comércio eletrônico tem regras sobre o que o site precisa informar (Decreto 7.962/2013: identificação, endereço e contato). Conferir se o e-mail pode seguir opcional e se faltam nome, CNPJ e endereço no rodapé. O código não decide isso.
