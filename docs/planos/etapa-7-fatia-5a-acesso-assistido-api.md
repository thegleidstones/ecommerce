# Etapa 7, fatia 5a: acesso assistido (API)

## Context
A equipe não consegue ver nem ajustar o painel de um lojista: hoje precisaria da senha dele. Numa loja suspensa, os pedidos já pagos ficam sem atendimento (limite da fatia 2, decisão 0011). A ARQUITETURA (seção 6) prevê o acesso assistido: sessão da equipe, motivo, prazo e auditoria.

**Resultado esperado da 5a:** pela API, alguém da equipe inicia um acesso a uma loja, usa as rotas `/painel/*` dela por até 1 hora e encerra. Tudo fica auditado. As telas e a faixa de aviso ficam para a 5b.

**Decidido com o usuário em 22/12/2026:**
- **Administrador e suporte** entram e fazem tudo o que o dono faz, **inclusive o que mexe em dinheiro** (gateway, cancelamento de pedido pago, devolução, etiqueta). Financeiro e somente leitura não entram.
- Iniciar **não pede** o código do aplicativo.
- O lojista fica sabendo só pelo histórico da loja, sem nome da pessoa nem motivo. Sem e-mail.

## Decisões de desenho

| Tema | Escolha | Por quê |
|---|---|---|
| Sessão | Sem cookie novo. Vale o cookie da equipe, mais o cabeçalho `x-acesso-assistido: <id>` e uma linha aberta em `acessos_assistidos` | O cookie da equipe é da API e já segue nas chamadas do painel: um segundo cookie não protegeria mais. Sair do Master, trocar a senha, bloquear ou desativar a pessoa corta o acesso na hora |
| Id do acesso | Não é segredo: sozinho não abre nada | Pode ir na URL ao abrir o painel (5b) |
| Com e sem cabeçalho | Com ele, só a sessão da equipe vale, mesmo inválido (401). Sem ele, só a do lojista. **Nunca um no lugar do outro** | A pessoa pode ter as duas sessões no mesmo navegador |
| Uma loja só | A linha é lida com a loja do `x-loja` definida na transação (RLS), pelo id **e** pela pessoa | Id de outra loja ou de outra pessoa não encontra nada |
| Prazo | 60 min fixos, sem renovação. Valem também os 30 min de inatividade do Master | Quem precisar de mais inicia outro |
| Vários acessos | Um aberto por pessoa e loja; iniciar de novo encerra o anterior. Lojas diferentes podem ficar abertas em abas diferentes | O cabeçalho é por aba |
| Status da loja | Pendente, ativa ou suspensa | A suspensa é a que mais precisa |
| Permissões na loja | As do dono, menos `avisos.receber`, que é preferência pessoal | |
| Trocar a senha do lojista | Impossível: as rotas `@SessaoLojista` continuam recusando a equipe (403) | |
| Motivo | Lista fixa: `chamado`, `configuracao`, `investigacao`, `pedido_lojista`, `outro`. Número do chamado opcional (`^[A-Za-z0-9-]{1,30}$`) | Texto livre poderia trazer dado pessoal |
| Auditoria da plataforma | Início, fim e **cada requisição aceita**, inclusive leitura, gravada pelo guard antes de responder. Se não gravar, a requisição falha | Cobre rota nova sozinha e atende a pendência da 0007 |
| Histórico da loja | Início, fim e `acesso_assistido.alteracao` em cada escrita com sucesso, como "equipe de suporte" | O catálogo quase não audita: sem isso, o lojista não veria a mudança |
| Origens | `MASTER_ORIGINS` separada de `CORS_ORIGINS` (que passa a ser só do painel) | A 0011 exige isso antes do acesso assistido |

## Passos

0. Copiar este plano para `docs/planos/etapa-7-fatia-5a-acesso-assistido-api.md`. Skills `docker-subir-etapa` (Postgres, Redis e MinIO), `novo-campo-ponta-a-ponta` e `nova-tabela-multitenant`.

### Commit 1: separar as origens

1. `config/configuracao.ts`: `MASTER_ORIGINS` (lista). Erro se uma origem estiver nas duas listas ou for de loja.
2. `infra/http/cors.ts`, `bootstrap.ts` e `infra/auth/guard-origem.ts`:
   - Rotas `/master/*` aceitam só `MASTER_ORIGINS`; as outras, só `CORS_ORIGINS`.
   - Uma função única decide pela **rota encontrada** (`routeOptions.url`), nunca por `req.url`: `/%6Daster/...` chega à mesma rota e escaparia da comparação de texto.
   - `opcoesCors` vira `delegator` do `@fastify/cors`. No preflight, a rota é `*`: usar o caminho decodificado. A resposta real é conferida de novo pela rota.
   - O CORS passa a ligar se qualquer uma das listas tiver origem.
3. Ambiente: `apps/api/.env.example`, `infra/docker-compose.apps.yml`, `test/setup-ambiente.ts` e o `apps/api/.env` local (sem a variável, o Master local para de funcionar).
4. `test/apoio/app.ts`: ligar o CORS como no `bootstrap`. Nos testes de isolamento que percorrem rotas, usar a origem certa de cada caminho.

Commit: "API: separar as origens do Master e do painel"

### Commit 2: acesso assistido

5. **Contrato** (`packages/contratos/src`)
   - `acesso/acesso.ts`: `lojas.acessar` (administrador e suporte) e `PERMISSOES_ACESSO_ASSISTIDO`, derivada das do dono.
   - `acesso-assistido/acesso-assistido.ts` (novo, exportado no `index.ts`): nome do cabeçalho, motivos, entrada, resposta do início (`id`, `expiraEm`) e da consulta (`acesso`: null ou `id`, `loja`, `permissoes`, `expiraEm`).

6. **Banco:** migração `0042_acessos_assistidos`.
   - Colunas: `id`, `tenant_id`, `usuario_id`, `motivo`, `chamado`, `criado_em`, `expira_em`, `encerrado_em`.
   - RLS forçado por loja, só para `plataforma`: SELECT, INSERT e UPDATE apenas de `encerrado_em`. Nada para `app`.
   - Índice único parcial `(tenant_id, usuario_id)` com `encerrado_em is null`. CHECK do motivo.
   - Entrada na matriz de `test/isolamento/banco.e2e.spec.ts`.

7. **Autenticação** (`apps/api/src/infra`)
   - `auth/autenticador-sessao.ts`: em rota de lojista com o cabeçalho, ler a sessão da equipe e devolver o principal `equipe`.
   - `auth/acesso-assistido.ts` (novo): só a interface e o símbolo do verificador. O lint proíbe `infra/plataforma` fora de `modules/master-*`, então a implementação fica no módulo do passo 8.
   - `auth/guard-lojista.ts`: para o principal `equipe`, chamar o verificador, conferir a permissão da rota e montar o ator `equipe` com o `acessoAssistidoId`. O caminho do lojista não muda.
   - `contexto/contexto.ts`: `acessoAssistidoId` opcional no ator `equipe` e a função `atorPode(ator, permissao)`.
   - Trocar por `atorPode` as duas conferências que só aceitam lojista: `exigir` em `catalogo/produtos.service.ts` e `podeGerirEnvio` em `pedidos-painel/pedidos-painel.service.ts`. Sem isso, a equipe leva 403 em preço e estoque e não vê as ações de envio.
   - `auditoria/auditoria.ts`: chaves `acesso_id` e `recurso`.

8. **Módulo `apps/api/src/modules/master-acesso`** (global, por causa do verificador)
   - `POST /master/lojas/:id/acesso-assistido` (`lojas.acessar`, 201): encerra o aberto, cria o novo e audita nas duas tabelas, numa transação. Loja inexistente: 404. Dois inícios simultâneos: 409, como em `novoConvite`.
   - `GET /painel/acesso-assistido` (`loja.ler`): os dados do acesso; para o lojista, `acesso: null`.
   - `POST /painel/acesso-assistido/encerrar` (`loja.ler`, 204): grava o fim. Para o lojista, 404.
   - **Verificador**, numa transação só: acesso aberto e no prazo, pessoa ativa e com o acesso em dia, papel com `lojas.acessar`; depois grava a linha de auditoria com método, rota, `acesso_id`, `loja_id` e o id do recurso, se for UUID. A regra "pessoa ativa" sai de `papelAtivo`, em `guard-equipe.ts`, para uma função usada pelos dois.
   - Acesso vencido, encerrado ou de outra loja: 403 com `motivo: 'acesso_assistido_encerrado'`, auditado como `acesso.negado`.
   - **Interceptor:** depois de uma escrita com sucesso, grava `acesso_assistido.alteracao` no histórico da loja. Se falhar, só registra no log: a mudança já vale, e a linha da plataforma existe.

9. **Documentação:** seção da fatia 5a na 0011 (com os limites abaixo) e origens separadas; pendências resolvidas na 0002 e na 0007; origens na 0003; comentário de `pedidos-painel.controller.ts`; `MASTER_ORIGINS` no `CLAUDE.md`.

Commit: "Master (7, fatia 5a): acesso assistido na API"

## Testes
- **Unidade:** permissões por papel; nenhuma permissão do dono fica de fora sem decisão; `atorPode`; configuração e escolha de origens.
- **e2e das origens:** o painel não lê nem escreve em `/master/*`, e vice-versa; o mesmo com o caminho codificado (`/%6Daster/...`).
- **e2e `test/master/acesso-assistido` (novo), com o autenticador real:**
  - Suporte inicia, lê pedidos, muda preço e estoque e encerra; depois disso, 403.
  - Financeiro e somente leitura: 403 ao iniciar.
  - Id de outra loja, de outra pessoa, vencido ou inexistente: 403, auditado.
  - Cabeçalho com sessão da equipe inválida e cookie de lojista válido: 401.
  - Sair do Master, desativar a pessoa ou mudar o papel para financeiro corta o acesso.
  - Dois acessos em lojas diferentes funcionam juntos; repetir na mesma loja encerra o primeiro.
  - Loja suspensa: a equipe entra, e o lojista continua barrado.
  - `trocar-senha` e `sessao` do lojista: 403 para a equipe.
  - Cada leitura gera linha na plataforma. O histórico mostra início, alteração e fim sem id, nome nem motivo.
- **e2e `isolamento`:** com acesso à loja A, percorrer todas as rotas do painel pedindo a B (403) e ids da B (404).

## Verificação
1. `pnpm turbo run lint typecheck test build --filter=...[origin/main]` e `pnpm format:check`.
2. `pnpm --filter @ecommerce/api test:e2e` com `auth`, `isolamento`, `master`, `pedidos`, `catalogo`, `painel-loja` e `integracoes`.
3. No navegador, com API, painel e Master no ar: entrar nos dois e fazer uma escrita em cada um, para conferir as origens. No console do painel, um `fetch` a `/master/lojas` tem de ser bloqueado.
4. Agente `seguranca-revisor` antes de cada commit; depois do último, skill `docker-parar-tudo`.

## Limites a registrar
- **Risco aceito:** uma sessão roubada de suporte ou administrador abre qualquer loja, com os dados dos clientes, e pode trocar o gateway de pagamento, sem confirmação por código. Restam os 30 min de inatividade, a auditoria e a restrição de acesso na borda.
- **O painel do lojista não tem tela de histórico**: hoje ele só existe em `GET /painel/auditoria`. Até a tela existir, o lojista não vê o acesso. Incluir na 5b.
- Escritas que já auditam geram duas linhas no histórico.
- Uma requisição que já passou pelo guard termina, mesmo que o acesso seja encerrado nesse instante.
- Um acesso que vence sozinho não gera linha de fim; o prazo está em `acessos_assistidos`.
- Conectar o Melhor Envio exige a conta do lojista: a equipe configura e testa, mas a autorização é dele.
- Aviso de conflito em edição simultânea: só onde já existe (aparência).
- **Jurídico, sem decisão no código:** base contratual para a equipe ver dados dos clientes e agir no dinheiro da loja, e prazo de guarda destes registros.
- **Deploy:** definir `MASTER_ORIGINS` e aplicar a migração `0042` antes da API.

## Fatia 5b (plano próprio)
Botão "Acessar painel" com motivo no Master, abertura do painel em outra aba, faixa "Acesso de suporte" com o tempo restante e "Encerrar", e a tela de histórico do lojista.

## Comando para depois do `/clear`
```
Implemente a etapa 7, fatia 5a, seguindo o plano em C:\Users\gleid\.claude\plans\planeje-a-etapa-7-delegated-parasol-of-80fa305d-c3aa-4471-aeb1-c98e71cc82af.md
```
