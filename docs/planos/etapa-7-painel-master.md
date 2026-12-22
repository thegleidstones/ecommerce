# Etapa 7: painel Master (divisão e plano da fatia 1)

## Context
O cancelamento de pedido pago (etapa 5, fatias 9a e 9b) fecha o item 4 do roteiro. O item 5 é a NF-e, mas a API fiscal ainda não foi escolhida. O plano da fatia 9 já previa esse caso: **o Master vem antes**. Confirmado com o usuário em 22/12/2026.

Hoje `apps/master` não existe. A API já tem o login da equipe com segundo fator (`modules/master-auth`) e o cadastro, a busca, a ativação, o convite e o documento das lojas (`modules/master-lojas`). Sem telas, cada loja nova depende de chamadas manuais à API.

**Resultado esperado da fatia 1:** a equipe entra com segundo fator, cadastra uma loja, reenvia o convite e ativa a loja pelo navegador.

## Antes de começar
A fatia 9b está na pasta, **sem commit** (22 arquivos alterados e 6 novos). Fechar a 9b primeiro: testes, `seguranca-revisor` e commit. A etapa 7 não entra no mesmo commit.

## Divisão da etapa

| Fatia | Conteúdo | Por que nesta ordem |
|---|---|---|
| **1** | `apps/master`: entrada com 2FA e telas de lojas | A API já existe |
| **2** | Suspender e reativar loja (contrato, API e tela) | Não há rota de suspensão; vários documentos esperam por ela |
| **3** | Equipe: criar, desativar, liberar o 2FA, trocar a senha, e comando para o primeiro administrador | Só a semente cria a equipe, e ela recusa produção |
| **4** | Problemas do outbox: listar, reenviar e limpar `eventos-problema` | Hoje a fila não tem tela nem prazo de limpeza |
| **5a e 5b** | Acesso assistido: API (sessão própria, motivo, prazo, auditoria), depois telas e faixa de aviso | A mais sensível; aproveita as anteriores |

Cada fatia da 2 em diante ganha plano próprio. Ficam fora da etapa: planos, assinaturas, métricas, recursos por loja e saúde da loja.

**A decidir nos planos seguintes:**
- Fatia 2: o que acontece com pedidos em aberto, webhooks, conciliação e renovação do frete de uma loja suspensa. Recomendação: a vitrine e o painel fecham, mas o dinheiro que entrou continua sendo confirmado.
- Fatia 5: que papéis podem editar e quais ações pedem permissão extra.

---

# Fatia 1: `apps/master`, entrada e lojas

## Decisões de desenho

| Tema | Escolha | Por quê |
|---|---|---|
| Aplicação | Next.js com exportação estática, porta 3003, mesma base de `apps/painel` | Separação já decidida na ARQUITETURA, seção 6 |
| Código comum | Vai para `packages/ui`, no caminho novo `@ecommerce/ui/painel` | O pacote já previa que o painel o adotaria. Copiar criaria duas versões |
| Mudança no painel | Os arquivos antigos viram reexportações de uma linha | 38 arquivos os importam; nenhum precisa mudar |
| Contrato, banco e rotas | **Sem mudança** | Os schemas de `auth.ts` e `lojas.ts` já cobrem as telas |
| QR do segundo fator | Gerado no navegador a partir de `uriOtpauth`, com o segredo em texto ao lado | O segredo não vai a nenhum serviço externo |
| Códigos de recuperação | Mostrados uma vez, só na memória da tela; é preciso marcar "Guardei os códigos" para seguir | A API não os mostra de novo |
| Permissões | Menu e botões saem de `permissoes` em `GET /master/auth/sessao` | A API confere de novo |
| Documento completo | Botão "Ver documento", só com `lojas.documento.ler`; some ao sair da tela | Cada consulta fica auditada |

## Passos

0. Copiar este plano para `docs/planos/etapa-7-painel-master.md`. Usar a skill `docker-subir-etapa` (Postgres e Redis).

1. **`packages/ui/src/painel/`**, com a entrada `./painel` e `./painel.css` no `package.json`:
   - De `apps/painel/src/componentes`: `aviso`, `botao`, `campo`, `lista-cartoes`, `paginacao`.
   - De `apps/painel/src/lib/api.ts`: só a parte genérica (`ErroApi`, `criarClienteApi`, `montarConsulta`, `mensagemDeErro`). Loja escolhida e redirecionamento ficam no painel.
   - De `lib/validacao.ts` e `lib/formatos.ts`: mensagens do Zod, `aplicarProblemasDaApi`, `formatarNumero` e `formatarDataHora`.
   - De `globais.css`: variáveis e classes comuns. O painel importa esse arquivo e mantém o que é só dele.
   - Os testes acompanham o código movido.

2. **Base de `apps/master`:** `package.json`, `next.config.ts`, `tsconfig`, ESLint, Vitest e `.env.example` no molde do painel. Ler antes o guia em `node_modules/next/dist/docs/` (exigência de `apps/painel/AGENTS.md`) e consultar no Context7 a biblioteca de QR.

3. **Sessão** (`src/lib/sessao.tsx`): `GET /master/auth/sessao`, `pode(permissao)` e `sair`. Um 401 leva a `/entrar`. A tela recarrega se for restaurada pelo "voltar" do navegador, como no painel.

4. **`/entrar`**, em etapas:
   - E-mail e senha.
   - `segundo_fator`: código do aplicativo ou de recuperação.
   - `cadastrar_segundo_fator`: QR, confirmação e códigos de recuperação.
   - Verificação expirada ou tentativas demais (401): volta à senha, com a mensagem da API.
   - 403 no primeiro login: mostra que um administrador precisa liberar o acesso.

5. **`/lojas`:** busca por nome, subdomínio ou documento, com situação e paginação. **A busca não vai para a URL**, porque pode ser um CPF.

6. **`/lojas/nova`:** `cadastrarLojaEntradaSchema` no formulário. O 409 de subdomínio aparece no campo. O resultado diz se o convite saiu e até quando vale, ou que o dono já tinha login.

7. **`/lojas/detalhe?id=`:** dados da loja, "Ativar loja" com confirmação, "Reenviar convite" (o 409 "O dono já definiu a senha" aparece como aviso) e "Ver documento".

8. **Ambiente:**
   - `http://localhost:3003` em `CORS_ORIGINS` (`apps/api/.env.example` e `infra/docker-compose.apps.yml`). O `apps/api/.env` local precisa da mesma linha.
   - Entrada `master` em `.claude/launch.json`.
   - Comandos e porta no `CLAUDE.md`.

9. **Documentação:** decisão nova `docs/decisoes/0011-painel-master.md` e roteiro em `etapa-5-pagamentos-frete-fiscal.md` (Master antes da NF-e).

Commit: "Master (7, fatia 1): entrada com segundo fator e lojas"

## Testes
- **`packages/ui`:** os testes movidos passam sem mudança de comportamento.
- **`apps/master` (unidade):** passagem entre as etapas da entrada, erros 401, 403 e 409, permissão por papel e textos do convite. Um teste garante que o cliente nunca envia `x-loja`.
- **API:** sem rota nova. Rodar `auth` e `isolamento`, que já cobrem o login da equipe e o Master.

## Verificação
1. `pnpm turbo run lint typecheck test build --filter=...[origin/main]` e `pnpm format:check`.
2. `pnpm --filter @ecommerce/api test:e2e` com `auth` e `isolamento`.
3. No navegador, com API, worker, `demo:resend` e Master no ar:
   - Entrar como administrador da semente, cadastrar o 2FA, sair e entrar de novo com o aplicativo e com um código de recuperação.
   - Cadastrar uma loja, conferir o convite no `demo:resend`, definir a senha no painel, ativar e abrir a vitrine.
   - Entrar como suporte e somente leitura: sem cadastrar, ativar, convidar ou ver documento.
   - Repetir em 375 px e só pelo teclado.
4. No painel do lojista, conferir entrada, pedidos e produtos: o CSS e os componentes mudaram de lugar.
5. Agente `seguranca-revisor` antes do commit; depois dele, skill `docker-parar-tudo`.

## Limites a registrar
- O detalhe não mostra o dono nem se o convite foi usado: a API não devolve isso.
- **Produção:** o Master só pode ser publicado depois da fatia 3 (primeiro administrador) e com restrição de acesso na borda (Cloudflare Access ou IP).
- O contador diário contra força bruta do segundo fator (pendência da 0003) entra na fatia 3.

## Em paralelo, com o usuário
- Pedir as propostas de API fiscal e falar com o contador: a NF-e é a próxima etapa depois desta.
- Abrir um PR de `gleidson` para `main`, porque o CI só roda em PR ou push na `main`.

## Comando para depois do `/clear`
```
Implemente a etapa 7, fatia 1, seguindo o plano em C:\Users\gleid\.claude\plans\verifique-qual-a-proxima-velvet-marble-of-76c5765e-fe39-4905-91f3-1120871013a7.md
```
