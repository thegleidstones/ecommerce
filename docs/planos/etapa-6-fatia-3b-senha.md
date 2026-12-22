# Etapa 6, fatia 3b: redefinir e trocar a senha do lojista

Feita em 22/12/2026. Decisões em `docs/decisoes/0003-autenticacao.md` e `0010-email.md`.

## Context
O lojista que esquece a senha fica trancado para fora: o convite (3a) só cria a primeira senha e nunca troca uma existente. Também não há como trocar a senha já logado. As duas coisas estão pendentes na decisão 0003, e a 0010 lista "3b: Redefinir senha" como a próxima fatia.

**Decidido com o usuário em 22/12/2026:** a fatia inclui a troca logado; um e-mail avisa que a senha foi alterada; o link vale 1 hora.

Fora do escopo: senha da equipe (Master), verificação de e-mail e avisos ao lojista sobre pedidos (fatia 4).

## Decisões de desenho

| Tema | Escolha | Por quê |
|---|---|---|
| Loja do evento | A senha é do usuário, mas o outbox e os jobs exigem loja. A função do banco usa uma das lojas do usuário (menor `tenant_id`). Sem loja, nenhum e-mail sai. | Mantém a regra "todo job carrega a loja" sem mudar o outbox. |
| Não revelar contas | A API gera id e hash para qualquer e-mail, chama a função (que não devolve nada) e responde sempre 204, nunca antes de 500 ms. | Resposta e tempo iguais, com ou sem conta. Erro do banco continua aparecendo como erro. |
| Quem não tem senha | Nada é enviado; a tela orienta a usar o convite. | O link não pode substituir o convite. |
| Vários pedidos | No máximo 3 links por usuário por hora, no banco e em silêncio. Um link novo **não** invalida os anteriores; usar um, ou trocar a senha, invalida todos. | Quem pede links em nome de outra pessoa não a impede de entrar: os que chegaram valem. |
| Token | HMAC do id, como no convite, com outra subchave (`link-redefinicao`). | Não passa por banco, outbox nem Redis, e um token de convite não serve aqui. |
| Sessões | As duas trocas revogam todas. Na troca logado, este navegador ganha sessão nova. Depois do link, a pessoa entra de novo. | Quem conhecia a senha antiga perde o acesso. |
| Senha atual errada | 400 no campo `senhaAtual`, nunca 401. | No painel, 401 leva a `/entrar`. |
| Aviso | Evento `senha.alterada`; e-mail até 12 h depois da troca. O convite não gera aviso. | Mesmo prazo dos outros e-mails. |

## Implementação

**0. Preparo.** Copiar este plano para `docs/planos/etapa-6-fatia-3b-senha.md`. Skill `docker-subir-etapa`: `redis` e `postgres`.

### Parte 1: esqueci a senha e aviso (primeiro commit)

**1. Contrato** (`packages/contratos/src/auth/auth.ts`)
- `pedirRedefinicaoEntradaSchema` `{ email }` e `redefinirSenhaEntradaSchema` `{ token, senha }`. O formato de 43 caracteres sai de `tokenConviteSchema` para uma base comum.

**2. Banco** (`schema/credenciais.ts`, migração `0034`, no molde de `0005` e `0033`)
- Tabela global `redefinicoes_senha`: `id`, `usuario_id`, `token_hash` (único), `expira_em`, `usado_em`, `revogado_em`, `criado_em`. Índice por usuário e data. RLS ativo e forçado; acesso só do `resolvedor_acesso`, por coluna.
- Permissões novas do `resolvedor_acesso`:
  - `UPDATE (hash_senha)` e `SELECT (updated_at)` em `credenciais_lojista`, com política de UPDATE;
  - `INSERT` em `outbox_eventos`, com política só para `senha.redefinicao_solicitada` e `senha.alterada`;
  - recriar `auditoria_plataforma_eventos_lojista` com essas duas ações.
- Funções `SECURITY DEFINER`:

| Função | Papel | Faz |
|---|---|---|
| `solicitar_redefinicao_senha(email, id, hash, request_id, ip)` | `login_lojista` | Trava por usuário (`pg_advisory_xact_lock`), confere senha existente, loja e teto; grava linha (1 h), auditoria e evento. Devolve `void`. |
| `redefinir_senha_por_link(hash, hash_senha, request_id, ip)` | `login_lojista` | Consome o link com UPDATE condicional, troca o hash, revoga os outros links, audita e grava `senha.alterada`. Devolve o usuário ou null. |
| `redefinicao_para_envio(loja, id, hash)` | `sistema` | E-mail e vencimento, só com o link aberto, no prazo e o usuário membro da loja. |
| `senha_alterada_para_envio(loja, usuario)` | `sistema` | E-mail e data da troca, só até 12 h depois e com o usuário membro da loja. |

- A parte comum das trocas (hash, links, auditoria, evento) fica numa função interna, sem `EXECUTE` para nenhum papel da aplicação; a parte 2 a reaproveita.

**3. API** (`modules/auth-lojista`, `infra/auth`, `credenciais-lojista.service.ts`)
- `token-link.ts`: `tokenDaRedefinicao`, com o cálculo compartilhado com `tokenDoConvite` (cujo valor não muda).
- `POST /painel/auth/esqueci-senha`: 10 por IP em 15 min.
- `POST /painel/auth/redefinir-senha`: 20 por IP. Link inválido: 400 sem campo. No sucesso, `revogarTodas` e limpeza das falhas e do atraso de login da conta (método novo em `LimitesService`); senão, quem errou a senha várias vezes receberia 429 com a senha nova.
- `entrar`: depois de criar a sessão, reler a credencial. Se o hash mudou, encerrar a sessão e responder 401. Fecha a corrida em que um login com a senha antiga termina logo após a troca.

**4. Worker** (`modules/emails`, `infra/filas/filas.ts`, `worker.module.ts`)
- `email-senha.consumidor.ts`: os dois eventos viram as tarefas `enviar-email-redefinicao` `{ tenantId, redefinicaoId }` e `enviar-email-senha-alterada` `{ tenantId, usuarioId, eventoId }`. Só ids.
- `emails-senha.service.ts`, no molde de `emails-convite.service.ts`; extrair de lá o envio em nome da plataforma (remetente, sem resposta, sem etiquetas, recusa definitiva). `Idempotency-Key`: id do link ou do evento.
- Dois casos novos em `TarefasEmails.ler`, dois métodos em `DestinatariosLojista` e dois tipos em `TipoEmail`.
- Modelos `redefinir-senha.ts` (link `/redefinir-senha#token=`, vencimento, "se não foi você, ignore") e `senha-alterada.ts` (data; "se não foi você, use Esqueci a senha e fale com a equipe"), sobre `montarMoldura`. Sem o nome do usuário.

**5. Painel**
- `/esqueci-senha`: campo de e-mail e, depois, a mesma mensagem para todos: "Se houver uma conta com este e-mail, o link chega em alguns minutos. Se você ainda não criou a senha, use o convite."
- `/redefinir-senha`: extrair de `definir-senha.tsx` um componente comum (lê o token, limpa a barra de endereço, mostra `FormularioSenha`, sai e vai a `/entrar`). As duas páginas passam só rota, nome do parâmetro e textos. Link recusado oferece pedir outro.
- `/entrar`: link "Esqueci a senha" e aviso para `?senha=redefinida`, com o mesmo cuidado de `?senha=criada` (sempre pede o login).

### Parte 2: trocar logado (segundo commit)

- **Contrato:** `trocarSenhaEntradaSchema` `{ senhaAtual, senhaNova }`; a nova precisa ser diferente.
- **Banco** (migração `0035`): `trocar_senha_lojista(usuario, hash_atual, hash_novo, request_id, ip)`, para `login_lojista`. Só troca se o hash ainda é o que a API conferiu.
- **API:** `POST /painel/auth/trocar-senha`, com `@SessaoLojista()`.
  - Lê o e-mail com `lojistaPorId` e a credencial com `paraLogin`.
  - Usa os mesmos limites do login (`antesDoLogin`, `falhaDeLogin`, `sucessoDeLogin`): uma sessão roubada não serve para adivinhar a senha.
  - No sucesso, `revogarTodas`, sessão nova e cookie novo.
- **Painel:** página `(painel)/conta` com nome, e-mail e o formulário. Link "Minha conta" em `topo-acoes` (`moldura.tsx`), para todos os papéis. `FormularioSenha` ganha o campo opcional da senha atual, e o erro da API aparece nele.

## Testes
- **Unidade:** token (valor do convite inalterado, subchaves diferentes), contratos, HTML dos dois modelos, leitura do link no painel. HTML dos e-mails atuais sem mudança.
- **e2e `emails/senha` (novo):** do pedido ao link no `ResendFalso`, senha nova, login e aviso. Evento repetido manda um e-mail só. Link vencido, usado ou de outra loja não sai. Token e e-mail nunca aparecem em outbox, filas ou log.
- **e2e `auth`:**
  - resposta igual para e-mail com conta, sem conta e só com convite;
  - quarto pedido na hora não gera link, e os três primeiros valem;
  - usar um link invalida os outros; duas trocas simultâneas com o mesmo link: só uma vale;
  - token de convite recusado na redefinição, e o contrário;
  - sessões antigas caem; conta em atraso entra depois de redefinir;
  - troca logado: senha atual errada (400 e atraso crescente), sessão atual renovada e as outras derrubadas.
- **e2e `isolamento`:** matriz de privilégios, lista de funções por papel, colunas do `resolvedor_acesso`; ele não grava outro tipo de evento; `sistema` só lê o destinatário com loja e hash certos.

## Verificação
1. `pnpm turbo run lint typecheck test build --filter=...[origin/main]` e `pnpm format:check`.
2. `pnpm --filter @ecommerce/api test:e2e` com os arquivos `auth`, `emails`, `isolamento` e `eventos`.
3. No navegador, com `demo:resend`, API, worker e painel: pedir o link com a conta da Aurora, redefinir, entrar, trocar em "Minha conta" e ver os e-mails. Conferir em 375 px, por teclado, e o link fora da barra de endereço.
4. Agente `seguranca-revisor` antes de cada commit. Depois do último, skill `docker-parar-tudo`.

## Documentação
- `0003`: rotas, funções, limites; fechar redefinição e troca em "Ainda não feitos".
- `0010`: seção "Fatia 3b", próxima fatia (4) e os limites:
  - até 3 e-mails por hora podem ser provocados por terceiros a quem tem conta;
  - se o Redis cair entre a troca e a revogação, as sessões antigas continuam (a resposta é erro);
  - lojista na lista de bloqueio do Resend não recebe o link;
  - deploy: migração, depois todos os workers, depois a API e o painel.
- `resend.md`: os dois e-mails novos. Índice em `etapa-5-pagamentos-frete-fiscal.md` e `CLAUDE.md`, se citarem a fatia.

## Commits
1. "E-mail (6, fatia 3b): redefinir senha por link e aviso de senha alterada"
2. "Painel (6, fatia 3b): trocar a senha em Minha conta"

## Diferenças para o plano
- O teto de 3 links por hora conta só os abertos (revisão de segurança): com os usados e revogados, quem teve a senha trocada por outra pessoa ficaria até 1 hora sem conseguir um link.
- Os campos de senha e de hash passaram a ser ocultados no log em qualquer nível (revisão de segurança).
- No celular, as ações do topo do painel vão para uma segunda linha quando falta espaço para o nome da loja.
- As páginas `/definir-senha` e `/redefinir-senha` usam direto o componente comum `SenhaPorLink`; `definir-senha.tsx` saiu.
