# Etapa 7, fatia 1: continuação (22/12/2026)

Plano completo da etapa: `docs/planos/etapa-7-painel-master.md`. Este arquivo diz onde a implementação parou e como terminar.

> **Concluída em 22/12/2026.** O estado e os próximos passos abaixo são o registro de quando a implementação parou. Resultado em `docs/decisoes/0011-painel-master.md`.

## Estado
- **Fatia 9b:** commitada em `1b2f67a`. O "Antes de começar" do plano está cumprido.
- **Passo 0:** plano copiado para `docs/planos/`. O roteiro em `etapa-5-pagamentos-frete-fiscal.md` já tem o Master antes da NF-e.
- **Passo 1 (`packages/ui`):** código escrito, **sem commit, sem compilar e sem teste**. O painel do lojista não compila até o `pnpm install`.
- **Passos 2 a 9:** não começaram. `apps/master` não existe e nenhum container do Docker está no ar.

### O que já mudou no passo 1
- `packages/ui/src/painel/`: `aviso`, `botao`, `campo`, `lista-cartoes`, `paginacao`, `api` (com `api.spec.ts`), `formatos` (com um spec novo), `validacao` e `index`. Entradas `./painel` e `./painel.css` no `package.json`, com `zod` em dependências e `react-hook-form` como peer opcional.
- `validacao.ts` exporta `configurarMensagensZod()`, chamada explicitamente por cada painel: `sideEffects` do pacote só cobre CSS, e o empacotador descartaria um import só pelo efeito.
- `apps/painel`: componentes viraram reexportações. `lib/api.ts` manteve loja escolhida, `clienteDaLoja` e redirecionamento; `lib/formatos.ts`, dinheiro, CEP e telefone; `globais.css` importa `painel.css` e manteve a barra de salvar e o que é só dele.

## Por que parou
Um único comando criava o `apps/master`, mudava os arquivos de ambiente e rodava `pnpm install`. O modo automático o bloqueou sem dizer o motivo, e nada dele foi executado. Se bloquear de novo, parar e perguntar ao usuário, sem contornar.

As ações que ele fazia:
1. Criar os arquivos de `apps/master`.
2. Incluir `http://localhost:3003` em `CORS_ORIGINS`: `apps/api/.env` (local, não versionado), `apps/api/.env.example` e `infra/docker-compose.apps.yml`.
3. Incluir a entrada `master` (porta 3003) em `.claude/launch.json`.
4. Rodar `pnpm install`: baixa `qrcode.react` 4.2.0 e atualiza o `pnpm-lock.yaml`.

## Próximos passos
1. `pnpm install`; depois lint, tipos, testes e build de `@ecommerce/ui`, `@ecommerce/painel` e `@ecommerce/loja`, para validar o passo 1 antes de seguir.
2. Criar o `apps/master` com o desenho abaixo.
3. Ambiente (ações 2 e 3 acima).
4. `docs/decisoes/0011-painel-master.md`, com os limites do plano, e porta e comandos do Master no `CLAUDE.md`.
5. Seção "Verificação" do plano: Docker com Postgres e Redis, turbo, `format:check`, e2e de `auth` e `isolamento`, navegador (inclusive 375 px, teclado e o painel do lojista).
6. Agente `seguranca-revisor`, commit "Master (7, fatia 1): entrada com segundo fator e lojas" e skill `docker-parar-tudo`.

## Desenho do `apps/master`
**Base:** copiar do painel `package.json`, `next.config.ts` (exportação estática), `tsconfig`, ESLint, Vitest, `AGENTS.md` e `.env.example`. Guia já lido: `node_modules/next/dist/docs/app/guides/static-exports.md`.

**`lib/api.ts`:** `criarClienteApi` sem `lerLoja`, então `x-loja` nunca é enviado. Um 401 recarrega em `/entrar`.

**`lib/entrada.ts`** (etapas: verificando, senha, segundo fator, cadastro, códigos, concluída):
- Todas as chamadas usam `semRedirecionar`.
- `POST /master/auth/segundo-fator/cadastro` sai junto com o envio da senha, nunca em `useEffect`: no modo estrito rodaria duas vezes e geraria dois segredos.
- A API usa 401 para tudo no código. Só a mensagem "Código incorreto." deixa a pessoa na etapa; os outros 401 e o 403 voltam à senha com a mensagem da API; 429 e falha de rede ficam na etapa.

**`/entrar`:**
- Alternar entre código do aplicativo (`codigoTotpSchema`) e de recuperação (`codigoRecuperacaoSchema`): a união do contrato daria mensagem genérica. Tirar espaços do que foi digitado.
- `QRCodeSVG` de `qrcode.react` com `value`, `level="M"`, `marginSize={4}` e `title`; fundo branco também no tema escuro. Segredo em grupos de 4.
- Códigos de recuperação: aviso do navegador (`beforeunload`) até marcar "Guardei os códigos".

**Sessão e topo:**
- `pode` lê `permissoes` da resposta da API. Recarregar em `pageshow` com `persisted`.
- Se "Sair" falhar, mostrar o erro e ficar na tela: a sessão continuaria aberta, e `/entrar` voltaria direto para as lojas.

**`/lojas`:** busca e página só no estado do React, com aviso em comentário do porquê (CPF no histórico).

**`/lojas/nova`:** há dois 409. "Este subdomínio já está em uso." vai ao campo do subdomínio; o do e-mail com convite pendente em outra loja, ao e-mail do dono. O texto do convite diz que ele "vai para o e-mail", porque o envio é do worker.

**`/lojas/detalhe?id=`:**
- "Ativar loja" só com a loja `pendente`: a rota também ativaria uma suspensa, e isso é da fatia 2.
- "Ver documento" só quando o documento está mascarado (CPF); o CNPJ já aparece inteiro.
- 409 do convite como aviso, não como erro.
- Foco: levar ao resultado e à confirmação quando aparecem, e de volta ao botão em "Voltar".

**Testes de unidade:** etapas da entrada, erros 401, 403, 409 e 429, ações por papel, textos do convite, formato do documento e ausência de `x-loja`.
