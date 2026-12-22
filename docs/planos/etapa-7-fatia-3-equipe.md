# Etapa 7, fatia 3: equipe e primeiro administrador (3a API, 3b telas)

## Context
Hoje só a semente cria a equipe do Master, e ela recusa produção: sem esta fatia, ninguém entra no Master publicado. Também não há como desativar alguém, recuperar um acesso perdido ou trocar a senha. Falta ainda o limite diário contra força bruta do segundo fator, pendência da decisão 0003.

**Resultado esperado:** um comando no servidor cria o primeiro administrador. A partir daí, ele cuida da equipe pelo Master, e cada pessoa cuida da própria senha e dos próprios códigos.

**Decidido com o usuário em 22/12/2026:**
- O link para definir a senha aparece **uma vez na tela** do administrador, que o entrega à pessoa. Sem e-mail.
- As ações sobre a equipe **pedem o código do aplicativo** do administrador.
- 30 códigos errados no dia **bloqueiam a conta até um novo link** ser usado.
- Duas fatias, cada uma com revisão e commit próprios.

## Decisões de desenho

| Tema | Escolha | Por quê |
|---|---|---|
| Permissão | `equipe.gerir`, só do administrador, para ver e alterar | Os outros papéis não precisam da lista |
| Link | Token aleatório de 32 bytes, uso único, 24 h, um aberto por pessoa. O banco guarda só o SHA-256 | Diferente do convite do dono, nenhum worker precisa recalcular o token |
| Usar o link | Grava a senha, tira o bloqueio, zera os limites e derruba as sessões. Libera o cadastro do 2FA **só se não houver um ativo** | Uma regra serve à pessoa nova, à senha esquecida e ao 2FA refeito |
| Perdeu o celular | `refazerSegundoFator`: apaga o TOTP e os códigos, fecha o cadastro e gera um link | Se só liberasse o cadastro, quem tivesse a senha vazada cadastraria o próprio aplicativo |
| Quem altera quem | Ninguém altera a si mesmo. A transação trava os administradores ativos (`FOR UPDATE`, ordem por id) e confere de novo quem age | Sempre sobra um administrador, mesmo com duas ações simultâneas |
| Código errado na confirmação | 400 no campo `codigo`, nunca 401. Só TOTP, com os mesmos limites e a mesma proteção contra repetição do login | No Master, 401 leva à entrada |
| Contagem diária | Redis, 24 h desde o primeiro erro. Só códigos errados, no login e nas confirmações. Entrar não zera | Quem usa a conta todo dia não pode apagar os rastros do ataque |
| Bloqueio | Coluna no banco. Derruba as sessões. No login, 403 só depois da senha certa | Sobrevive ao Redis, e a resposta não revela contas |
| Sessão pendente do 2FA | Passa a guardar a versão do usuário, lida **antes** do hash. A sessão final nasce com essa versão | Hoje, trocar a senha ou desativar não derruba quem já passou da senha |

Fora desta fatia: mudar nome ou e-mail, recadastrar o próprio 2FA sem outro administrador e avisos por e-mail à equipe.

---

# Fatia 3a: API e comando

0. Copiar este plano para `docs/planos/etapa-7-fatia-3-equipe.md`. Skills `docker-subir-etapa` (Postgres e Redis) e `novo-campo-ponta-a-ponta`.

1. **Contrato** (`packages/contratos`)
   - `acesso/acesso.ts`: `equipe.gerir`.
   - `equipe/equipe.ts` (novo): pessoa (`id`, `nome`, `email`, `papel`, `ativo`, `acesso`, `linkAbertoAte`, `criadaEm`), entradas e o link (`token`, `expiraEm`). `acesso`: `aguardando_senha`, `aguardando_segundo_fator`, `completo` ou `bloqueado`.
   - `auth/auth.ts`: definir senha da equipe (`token`, `senha`) e gerar códigos (`codigo`). Reusar `trocarSenhaEntradaSchema` e `codigosRecuperacaoRespostaSchema`.

2. **Banco**: migração `0041`
   - Tabela `links_acesso_equipe`: `usuario_id`, `token_hash` único, `expira_em`, `usado_em`, `revogado_em`, `criado_por` (nulo no comando). Índice único parcial para o link aberto.
   - RLS só para `plataforma`: SELECT, INSERT e UPDATE de `usado_em` e `revogado_em`.
   - `segundo_fator_bloqueado_em` em `credenciais_equipe`.
   - Atualizar a matriz e a lista de políticas em `test/isolamento/banco.e2e.spec.ts`. É tabela global, sem `tenant_id`, como as outras da equipe.

3. **Base de autenticação** (`src/infra/auth`)
   - `sessoes.service.ts`: versão na sessão pendente, conferida em `lerPre2fa`, e `criar` aceitando essa versão.
   - `limites.service.ts`: contagem diária e a limpeza dela. Reusar `liberarConta` para o atraso do login.

4. **`master-auth`**
   - Extrair de `MasterAuthService` um `SegundoFatorService` exportado: conferir TOTP, contar erros, bloquear e auditar `auth.2fa_bloqueado`.
   - `POST /master/auth/definir-senha` (pública, teto por IP): consumo atômico, só para pessoa ativa. Resposta única: "Link inválido ou vencido."
   - `POST /master/auth/trocar-senha` (`@SessaoEquipe`): mesmo fluxo de `AuthLojistaService.trocarSenha`, com UPDATE condicionado ao hash conferido. Renova o cookie e revoga os links abertos.
   - `POST /master/auth/codigos-recuperacao` (`@SessaoEquipe`): pede o TOTP e troca todos os códigos.

5. **Módulo novo `modules/master-equipe`** (skill `novo-modulo-nestjs`), tudo com `equipe.gerir` e `no-store`
   - `GET /master/equipe`
   - `POST /master/equipe`: cria a pessoa e devolve o link. E-mail repetido: 409.
   - `POST /master/equipe/:id/papel`, `/desativar`, `/reativar` e `/link` (com `refazerSegundoFator`).
   - Papel, desativar e reativar repetidos devolvem a pessoa como está, sem nova auditoria. `/link` sempre gera outro e revoga o anterior; para pessoa inativa, 409.
   - Desativar revoga os links e, depois do commit, as sessões.
   - Auditoria na mesma transação (`equipe.criada`, `equipe.papel_alterado`, `equipe.desativada`, `equipe.reativada`, `equipe.link_gerado`, `equipe.2fa_reiniciado`), só com ids e papéis. Incluir as chaves de papel em `CHAVES_PERMITIDAS`.

6. **Comando do primeiro administrador** (`src/infra/plataforma/primeiro-administrador/`)
   - `pnpm --filter @ecommerce/api equipe:admin --nome … --email … --url-master …`; na imagem, `node dist/…/executar.js`. Usa só `PLATAFORMA_DATABASE_URL`.
   - Cria apenas se não houver administrador ativo. Com `--recuperar`, refaz o acesso de um administrador que já existe: reativa, apaga o 2FA e gera o link.
   - Trava contra duas execuções simultâneas. Auditoria com ator `sistema`.
   - Imprime o link só em terminal interativo; sem ele, recusa antes de gravar, para o link não parar em log.
   - Criação e revogação do link ficam num arquivo de `src/infra/plataforma`, usado também pelo módulo.

7. **Documentação**: 0011 (seção 3a e limites), 0003 (rotas, tabela, sessão pendente e pendências resolvidas) e `CLAUDE.md` (comando).

Commit: "Master (7, fatia 3a): equipe e primeiro administrador na API"

## Testes da 3a
- **Fluxo completo:** criar, usar o link, cadastrar o 2FA e entrar. Link usado, vencido, revogado ou de pessoa inativa: mesma resposta. Dois usos simultâneos: só um vale.
- **Permissões:** 403 dos outros papéis; não alterar a si mesmo; dois administradores se desativando ao mesmo tempo deixam um ativo.
- **Confirmação:** sem código, errado ou repetido dá 400, e nada muda.
- **Refazer o 2FA:** a senha antiga não chega ao cadastro; TOTP, códigos e sessões antigos deixam de valer.
- **Link só de senha:** o 2FA continua o mesmo.
- **Bloqueio:** o 30º erro bloqueia; o código certo não entra; o link desbloqueia; entrar não zera a contagem.
- **Sessão pendente:** trocar a senha ou desativar entre a senha e o código impede a entrada.
- **Comando:** cria uma vez, recusa a segunda, recupera e recusa sem terminal.
- **Sigilo:** auditoria e log sem e-mail, token, senha ou código.

---

# Fatia 3b: telas (`apps/master`)

1. **Código comum:** mover `FormularioSenha` e a leitura do token (`lib/senha.ts`) de `apps/painel` para `@ecommerce/ui/painel`, com reexportações no painel, como na fatia 1. Em `SenhaPorLink`, o cliente da API e a saída viram propriedades.
2. **`/definir-senha#token=…`:** token fora da barra de endereço ao abrir e só na memória. Ao terminar, encerra a sessão do navegador e leva a `/entrar` com aviso.
3. **`/equipe`:** lista com papel e situação; item no menu só com `equipe.gerir`.
4. **`/equipe/nova` e `/equipe/detalhe?id=`:** criar, mudar papel, desativar, reativar, "Gerar link de senha" e "Refazer o segundo fator". Usar `Confirmacao` com o campo do código. Na própria ficha, sem ações e com atalho para "Minha conta".
   - O detalhe sai da lista (`GET /master/equipe`), sem rota nova.
5. **Link gerado:** endereço montado com a origem da página, botão "Copiar", validade e o aviso de que não aparece de novo. Fica só na memória e some ao sair, como os códigos de recuperação.
6. **`/conta`:** dados, troca de senha e novos códigos de recuperação, reusando `CodigosRecuperacao` de `entrar.tsx`.
7. **Código recusado:** explicar que o código usado para entrar não vale de novo e que é preciso esperar o próximo.
8. **Sessão que não vale mais:** o guard responde 403, não 401, à conta desativada, bloqueada ou com o segundo fator refeito cuja sessão ainda esteja no Redis (revisão da 3a). O 403 de `GET /master/auth/sessao` também leva à entrada.
9. **Documentação:** 0011 (seção 3b).

Commit: "Master (7, fatia 3b): telas da equipe e da conta"

**Testes da 3b:** ações por situação e papel, montagem do link, erros no campo `codigo`, cliente sem `x-loja` e testes do painel passando depois da mudança de lugar.

---

## Verificação (nas duas fatias)
1. `pnpm turbo run lint typecheck test build --filter=...[origin/main]` e `pnpm format:check`.
2. 3a: `pnpm --filter @ecommerce/api test:e2e` com `auth`, `isolamento` e `master`. Rodar o comando num banco local migrado e sem semente.
3. 3b, no navegador, a partir desse banco vazio: comando, link, senha, 2FA, criar uma segunda pessoa e entrar com ela em outra janela. Depois, refazer o 2FA, desativar e ver a sessão cair. Conferir "Minha conta", 375 px, só teclado e, no painel do lojista, criar e trocar a senha.
4. Agente `seguranca-revisor` antes de cada commit; depois do commit, skill `docker-parar-tudo`.

## Limites a registrar
- Quem gera o link poderia usá-lo no lugar da pessoa. A auditoria mostra quem gerou, e o link da pessoa deixa de funcionar.
- No link só de senha, a senha antiga vale até ele ser usado, salvo se a conta estiver bloqueada.
- Um administrador sozinho que troque de celular precisa do comando.
- Se o Redis falhar depois do commit, as sessões podem não cair na hora. A pessoa desativada perde o acesso mesmo assim, porque o guard lê o banco.
- **Deploy:** migração antes da API. Quem estiver entre a senha e o código no momento da troca entra de novo.
- **Antes de publicar o Master**, continuam pendentes: restrição de acesso na borda, cabeçalhos de segurança e separação das origens da API (0011).

## Comandos para depois do `/clear`
```
Implemente a etapa 7, fatia 3a, seguindo o plano em C:\Users\gleid\.claude\plans\planeje-a-fatia-3-breezy-papert-of-1afe9acb-15be-4bd0-ab14-f8f0aeda3a86.md
```
Depois do commit da 3a:
```
Implemente a etapa 7, fatia 3b, seguindo o plano em C:\Users\gleid\OneDrive\Documents\workspaces\ecommerce\docs\planos\etapa-7-fatia-3-equipe.md
```
