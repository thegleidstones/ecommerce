# Etapa 6, fatia 3a: convite por e-mail e definir senha

Feita em 22/12/2026. Decisões em `docs/decisoes/0010-email.md`.

## Context
O convite do dono apontava para `/definir-senha`, página que não existia no painel, e a equipe precisava repassar o link à mão. Um dono novo não conseguia entrar.

**Decidido com o usuário em 22/12/2026:** o link do convite vai só por e-mail e sai da resposta do Master.

## O que a fatia faz

| Ponto | Escolha | Por quê |
|---|---|---|
| Token do link | HMAC do id do convite, com subchave da `CHAVE_SEGREDOS` | API e worker chegam ao mesmo token. Ele não passa por outbox nem Redis, e o banco guarda só o hash. |
| Gatilho | Evento novo `convite.criado`, só com ids | Mesma transação do convite. |
| Destinatário | Função `SECURITY DEFINER` só para o papel `sistema`, que só existe no worker | O papel `app` continua sem ler e-mail de usuário (decisão 0003). |
| Não repetir | Sem tabela: a chave de idempotência é o id do convite | Há um e-mail por convite. O desfecho vai ao log. |
| Remetente | `EMAIL_NOME_PLATAFORMA` (nova, obrigatória no worker com o Resend), sem `Reply-To` | O e-mail é da plataforma, não da loja. |

**Implementação**
- **Contrato** (`lojas/lojas.ts`): `conviteRespostaSchema` perde `link` e fica com `expiraEm`.
- **API:** `infra/auth/token-link.ts` (novo), sobre `subchave()`. Em `master-lojas.service.ts`, `emitirConvite` gera o id antes, deriva o token e grava o evento com `insert` simples, como `loja.ativada`.
- **Banco (`0033`):** `convite_para_envio(loja, id, hash)` devolve e-mail e nome da loja só se o convite está aberto, no prazo e o hash confere. Dono `resolvedor_acesso`, no molde da `0005`; as permissões de leitura já existem.
- **Worker:**
  - `infra/banco/destinatarios-lojista.service.ts` (novo), com `POOL_SISTEMA`. Regra nova no `eslint.config.js`: só `modules/emails` o importa.
  - Consumidor `email-convite` e tarefa `enviar-email-convite` na fila `emails`. `tarefas-emails.ts` passa a despachar pelo nome da tarefa, inclusive em `encerrarTravado`.
  - `modelos/base.ts`: separar a moldura comum da parte do pedido, **sem mudar o HTML dos cinco e-mails atuais**.
  - `MensagemEmail.tipo` aceita os tipos novos; `etiquetas` vai vazia, e o webhook da 2c já ignora e-mail sem etiqueta.
- **Painel:** página pública `/definir-senha`:
  - lê `#convite=` e o tira da barra de endereço, no molde de `integracoes/melhor-envio/retorno/retorno.tsx`;
  - pede senha e confirmação (`senhaSchema`), num componente que a 3b reaproveita;
  - no sucesso, encerra a sessão que houver no navegador e vai a `/entrar` com aviso;
  - link vencido, usado ou ausente: orienta a pedir outro convite.

**Testes**
- Do cadastro no Master ao link no `ResendFalso`, senha definida e login.
- Resposta, outbox, fila e log sem token nem e-mail.
- Convite revogado antes do envio, id de outra loja e `CHAVE_SEGREDOS` trocada: nada sai.
- HTML dos cinco e-mails atuais igual ao de antes.
- `auth.e2e` lia `convite.link`: passa a derivar o token pelo id.
- e2e: `auth`, `emails`, `isolamento`, `eventos`.

**Documentação:** 0003 (fecha o risco "Master conhece o link") e `resend.md` (rastreio de cliques desligado).
**Commit:** "E-mail (6, fatia 3a): convite do dono e definir senha"

## Diferenças para o plano
- `convite_para_envio` devolve também o vencimento do convite, para o e-mail dizer até quando o link vale.
- O job lê o id do convite do agregado do evento; `dados` leva o mesmo id.
