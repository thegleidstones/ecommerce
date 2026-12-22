# Etapa 6, fatia 4: avisos ao lojista por e-mail (fecha a etapa)

## Context
As fatias 1 a 3b estão commitadas. Falta a 4, a última da decisão 0010. Hoje o lojista só descobre uma venda, um pagamento divergente, uma contestação ou uma etiqueta com falha se abrir o painel. Alguns desses casos têm prazo (contestação) ou custam dinheiro (enviar um pedido já estornado).

**Decidido com o usuário em 22/12/2026:**
- Dono e gerente recebem todos os avisos.
- "Pedido pago" vem ligado, e cada pessoa pode desligar o seu, por loja. Os avisos de problema sempre saem.
- Entram também: resultado da contestação, estorno feito no provedor, devolução que falhou e Melhor Envio desconectado.

"Etapa 6" aqui é o e-mail transacional, como no roteiro de `docs/planos/etapa-5-pagamentos-frete-fiscal.md`. As assinaturas, chamadas de "Etapa 6" na seção 15 da `ARQUITETURA.md`, ficam fora.

## Divisão: três fatias, uma por sessão, um commit cada

| Fatia | Conteúdo | Camadas |
|---|---|---|
| **4a** | Base dos avisos e os cinco cujo evento já existe | contrato (permissão), banco, worker |
| **4b** | Quatro avisos que exigem evento novo no outbox | worker (pagamentos, frete, e-mails) |
| **4c** | Desligar "pedido pago" e o link do e-mail abrir na loja certa | contrato, banco, API, painel |

## Os nove avisos

O e-mail só sai se a condição ainda valer na hora do envio e o fato tiver até 12 h (`PRAZO_EMAIL_MS`).

| Fatia | Aviso | Evento | Condição relida no banco | Data do fato |
|---|---|---|---|---|
| 4a | `pedido_pago` | `pedido.pago` | pedido `pago` com pagamento aprovado, sem divergência nem contestação aberta | `pago_em` |
| 4a | `pagamento_divergente` | `pagamento.divergente` | `divergencia` preenchida e estorno não concluído | `divergente_em` |
| 4a | `contestacao_aberta` | `pagamento.contestado` | `contestacao = 'aberta'` | `contestacao_em` |
| 4a | `contestacao_encerrada` | `pagamento.contestacao_encerrada` | `ganha` (pagamento ainda aprovado) ou `perdida` (o texto muda) | `contestacao_encerrada_em` |
| 4a | `estornado_fora` | `pagamento.estornado`, só com `origem: 'provedor'` | `estornado_fora_em` preenchida | `estornado_fora_em` |
| 4b | `estorno_falhou` | **novo** `pagamento.estorno_falhou` | `estorno_estado = 'falhou'` | `updated_at` |
| 4b | `etiqueta_falhou` | **novo** `envio.falhou` | envio `falhou` | `updated_at` |
| 4b | `nao_entregue` | **novo** `envio.nao_entregue` | envio `nao_entregue` | `updated_at` |
| 4b | `frete_desconectado` | **novo** `integracao.reautorizar` | `erro_codigo = 'reautorizar'` | `testada_em` |

## Decisões de desenho

| Tema | Escolha | Por quê |
|---|---|---|
| Destinatários | Permissão nova `avisos.receber` (dono e gerente) em `packages/contratos/src/acesso/acesso.ts` | A regra fica num lugar só |
| Um job por pessoa | O consumidor lê `membros_loja` sob RLS (o papel `app` já pode) e enfileira um job por membro, só com ids | Ninguém vê o endereço dos outros, e a falha de um não repete o envio aos demais |
| Endereço | Função `membro_para_aviso(loja, usuario)`, só para o papel `sistema`; devolve e-mail e papel, e o serviço confere a permissão de novo | Mesmo desenho de `convite_para_envio` |
| Quem ainda não criou a senha | Não recebe (a função exige linha em `credenciais_lojista`) | Um e-mail digitado errado no cadastro receberia dados de vendas |
| Não repetir | Sem tabela. `Idempotency-Key` = `<eventoId>_<usuarioId>`; o `jobId` leva também a loja | Igual ao convite e à senha; o desfecho vai ao log |
| Remetente | Plataforma, sem `Reply-To` (`EnvioPlataforma`). O nome da loja vai no assunto | É a plataforma falando com o lojista, que pode ter várias lojas |
| Conteúdo | Número do pedido, valor, o que houve, o que fazer e um botão. Nada do comprador | Regra da fatia 1 |
| Mesmo texto para os dois papéis | Quando só o dono resolve (devolver, reconectar), o texto diz isso | O corpo não varia por pessoa |
| Link | `/pedidos/detalhe?id=<pedido>&loja=<loja>` ou `/integracoes?loja=<loja>` | A loja escolhida fica em `sessionStorage`: numa aba nova, quem tem várias lojas cairia na escolha |

---

## Fatia 4a: base e cinco avisos

0. Copiar este plano para `docs/planos/etapa-6-fatia-4-avisos-lojista.md`. Skill `docker-subir-etapa`: Postgres e Redis.
1. **Contrato:** permissão `avisos.receber`, com comentário e teste.
2. **Banco** (migração `0036`, molde da `0033`): função `membro_para_aviso`, dono `resolvedor_acesso`, `EXECUTE` só para `sistema`. Método `doAviso` em `infra/banco/destinatarios-lojista.service.ts`.
3. **Fila** (`infra/filas/filas.ts`): tarefa `enviar-email-aviso`, com `{ tenantId, eventoId, usuarioId, aviso, alvoId }`, schema e `idJobEmailAviso`. `alvoId` é o pedido, o pagamento, o envio ou a integração.
4. **Worker** (`modules/emails`):
   - `email-aviso.consumidor.ts`: mapa evento → aviso, no molde de `email-pedido.consumidor.ts`. Entra por último em `worker.module.ts`.
   - `emails-aviso.service.ts`: relê o alvo sob RLS, confere condição e prazo, busca o endereço e envia por `EnvioPlataforma`. Reaproveitar `venceuPrazo`, hoje privado em `emails-pedido.service.ts`.
   - `modelos/avisos-lojista.ts`: um arquivo com os textos por aviso, sobre `montarMoldura`, `paragrafo`, `botao` e `reais`. Os textos de contestação e estorno seguem `apps/painel/src/lib/conciliacao.ts` e `estornos.ts`.
   - Um caso novo em `TarefasEmails.ler` e os tipos em `TipoEmail`.

Commit: "E-mail (6, fatia 4a): avisos de pagamento ao lojista"

## Fatia 4b: eventos novos e quatro avisos

Skill `novo-evento-outbox`. Cada evento é gravado na transação que muda o estado, só com ids.

| Evento | Onde | Chave de idempotência |
|---|---|---|
| `pagamento.estorno_falhou` | `EstornoPagamentoService.falhar` | id + `estorno_solicitado_em` |
| `envio.falhou` | `EnviosService.falhar` e a função comum abaixo | id + `solicitado_em` |
| `envio.nao_entregue` | função comum abaixo | id do envio |
| `integracao.reautorizar` | `RenovacaoFreteService.gravar`, sem tokens novos | id + `testada_em` |

- `registrarEntrega` (`modules/frete/entrega-envio.ts`) já é chamada onde a compra termina, o cancelamento volta e o rastreio muda o estado. Ela passa a tratar também `falhou` e `nao_entregue`, com um nome que cubra os quatro casos. `EnviosService.falhar` passa a chamá-la.
- Com `solicitado_em` na chave, tentar comprar de novo e falhar outra vez gera outro aviso. Um cancelamento recusado que volta a `falhou` não gera.
- Quatro linhas no mapa do consumidor, quatro textos e quatro condições no serviço. Sem migração.

Commit: "E-mail (6, fatia 4b): avisos de etiqueta, entrega, devolução e frete"

## Fatia 4c: preferência e link no painel

Skill `novo-campo-ponta-a-ponta`.

1. **Contrato:** `avisosContaSchema` `{ pedidoPago: boolean }`.
2. **Banco** (migração `0037`): coluna `avisar_pedido_pago boolean not null default true` em `membros_loja`. A tabela já tem RLS e o papel `app` já a altera, então não há tabela nova.
3. **API** (`modules/painel-loja`): `GET` e `PUT /painel/conta/avisos`, com `avisos.receber`. O usuário vem sempre do contexto, nunca do corpo. Sem auditoria: é preferência pessoal.
4. **Worker:** o consumidor não enfileira `pedido_pago` para quem desligou.
5. **Painel:**
   - `/conta`: seção "Avisos por e-mail" com uma caixa de seleção, o nome da loja e a frase "Avisos de problema com pagamento ou envio sempre são enviados". Só aparece para dono e gerente. Usa `clienteDaLoja`, como `dados-loja.tsx`.
   - `lib/sessao.tsx`: `?loja=` escolhe a loja, só se ela estiver na sessão da pessoa. Se não estiver, é ignorado.
   - `lib/api.ts` e `entrar.tsx`: sem sessão ou sem loja escolhida, guardar o caminho atual em `sessionStorage` e voltar a ele depois do login, em vez de ir sempre a `/produtos`. "Sair" e "Trocar loja" não guardam e limpam o que houver.

Commit: "Painel (6, fatia 4c): escolher o aviso de pedido pago e abrir o pedido pelo e-mail"

---

## Testes
- **Unidade:** mapa evento → aviso, snapshots dos modelos (com escape do nome da loja), permissão por papel, `?loja=` e volta após o login. Os snapshots atuais não mudam.
- **e2e `emails/avisos` (novo, molde de `senha.e2e.spec.ts`):**
  - dono e gerente recebem, cada um o seu; operador, somente leitura e dono sem senha não recebem;
  - evento repetido manda um e-mail por pessoa; falha no envio a um não repete o do outro;
  - condição que deixou de valer ou fato com mais de 12 h não gera e-mail;
  - estorno feito pelo painel não gera `estornado_fora`;
  - nenhum endereço ou dado do comprador em outbox, fila ou log.
- **e2e de pagamentos e frete (4b):** cada evento sai uma vez por fato, inclusive com nova tentativa, e nada é gravado se a transação voltar.
- **e2e `isolamento/banco`:** `membro_para_aviso:sistema` na lista de funções; membro da loja B não é devolvido para a loja A.
- **e2e da 4c:** a preferência de uma pessoa ou loja não muda a de outra; operador recebe 403.

## Verificação (em cada fatia)
1. `pnpm turbo run lint typecheck test build --filter=...[origin/main]` e `pnpm format:check`.
2. `pnpm --filter @ecommerce/api test:e2e` com `emails`, `isolamento` e `eventos`; na 4b, também `pagamentos` e `frete`.
3. Com `demo:resend`, API, worker e painel: pagar um pedido da Aurora e ver o aviso. Na 4c, abrir o link sem sessão, entrar e cair no pedido; desligar o aviso e pagar outro. Conferir em 375 px e por teclado.
4. Agente `seguranca-revisor` antes do commit e, depois dele, skill `docker-parar-tudo`.

## Documentação
- `0010-email.md`: seções 4a, 4b e 4c; na 4c, marcar a etapa como concluída. Limites a registrar:
  - aviso que volta ou vai para endereço bloqueado não alerta ninguém (sem etiqueta, o webhook ignora);
  - cada venda gera e-mails a mais no Resend, um por dono e gerente: conferir a cota do plano antes dos pilotos;
  - deploy: migração, depois todos os workers, depois a API e o painel. Um worker antigo descarta os jobs novos.
- `0008`, `0009` e `resend.md`: eventos e e-mails novos. A 0008 lista "notificação por e-mail ao lojista" como fora do escopo: atualizar.
- Roteiro em `etapa-5-pagamentos-frete-fiscal.md` (o próximo item é cancelar pedido pago) e uma nota na seção 15 da `ARQUITETURA.md` sobre os dois sentidos de "Etapa 6".

## Fora desta etapa
Avisos por WhatsApp, resumo diário, aviso ao Master quando o e-mail volta, teto global por destinatário e reenvio manual.

## Para começar depois do `/clear`
```
Implemente a etapa 6, fatia 4a, seguindo o plano em C:\Users\gleid\.claude\plans\planeje-o-restante-da-quizzical-cloud-of-57d2084e-1fd4-4214-8e65-45e9ffb8518b.md
```
Nas sessões seguintes, trocar `4a` por `4b` e depois `4c`.
