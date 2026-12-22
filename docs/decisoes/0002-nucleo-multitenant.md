# 0002: Núcleo multi-tenant (Etapa 1)

Data: 15/12/2026. Situação: **Decidido**.

Base de isolamento entre lojas antes de qualquer domínio: tabelas de lojas, usuários, papéis e auditoria, papéis do Postgres, RLS por transação, contexto da loja por requisição, rotas do Master para cadastrar e ativar lojas, dados de exemplo e a suíte de isolamento da seção 5 da arquitetura. O plano passou pela revisão do agente `seguranca-revisor` antes da implementação.

## Decisões

| Tema | Decisão | Motivo |
|---|---|---|
| Papéis do Postgres | `migrador` (dono), `app` (API e worker), `plataforma` (só o módulo Master), `sistema` (publicador do outbox) e `resolvedor_acesso` (sem login, dono das funções de acesso). Nenhum é superusuário, ignora RLS, cria papéis ou bancos, tem CREATE no schema ou é membro de outro (exceto `migrador` em `resolvedor_acesso`, para trocar o dono das funções). | Cada processo com o mínimo. Uma falha no código do lojista não alcança o que só o Master pode fazer. |
| Privilégios | Nada é concedido por padrão (o `01-papeis.sh` não tem mais `ALTER DEFAULT PRIVILEGES ... GRANT`, e funções novas não ficam executáveis por PUBLIC). Cada migração concede por tabela; o teste confere a matriz. | Com a concessão automática, toda tabela nova (inclusive as da equipe) ficava acessível ao `app`. |
| RLS | Toda tabela do `public` tem RLS ativo e **forçado**, inclusive as globais. Políticas sempre com `TO <papel>`: políticas sem `TO` valem para todos e se somam com OU às dos outros papéis. | Uma política `TO plataforma USING (true)` somada a uma sem `TO` abriria todas as lojas. |
| Loja na transação | `set_config('app.tenant_id', $1, true)` dentro de `BEGIN`, por `BancoLoja.transacao` (papel `app`) e `BancoPlataforma.transacaoNaLoja` (papel `plataforma`). Em erro, `ROLLBACK` e a conexão é descartada. | Funciona com pooler; a loja some no fim da transação. |
| Master na loja | A `plataforma` também filtra por loja nas tabelas de loja (`membros_loja`, `auditoria_loja`, `outbox_eventos`). Só vê todas em `tenants`, nas tabelas da equipe e na `auditoria_plataforma`. | Item 7 da seção 5: o suporte enxerga só a loja escolhida. |
| Identidade do lojista | `usuarios_lojista` global (e-mail único) + `membros_loja` por loja (com papel). O `app` não acessa `usuarios_lojista`: usa `lojista_por_email` e `lojas_do_usuario` (SECURITY DEFINER, `search_path` fixo) e, para os nomes no histórico, `pessoas_da_loja` (etapa 7, fatia 5b), que só enxerga a loja da transação. | Um login para várias lojas, sem permitir listar e-mails de todas as lojas nem trocar o e-mail de outro dono. |
| Papéis e permissões | Fixos. Equipe: `administrador`, `suporte`, `financeiro`, `somente_leitura`. Lojista: `dono`, `gerente`, `operador`, `somente_leitura`. O mapa papel → permissões fica em `packages/contratos/src/acesso`. | Simples e tipado. Papéis personalizados ficam para depois. |
| Autenticação | Só a interface `Autenticador` e os guards. Em produção nenhum autenticador reconhece ninguém: toda rota protegida responde 401. Guard global com negação por padrão (rota sem `@Publica`, `@AcessoLojista` ou `@AcessoEquipe` responde 403). O autenticador falso dos testes fica em `apps/api/test/`, fora do build. | Better Auth entra em etapa própria, já com estas tabelas. |
| Loja do lojista | Cabeçalho `x-loja`, conferido com `lojas_do_usuario` antes de entrar no contexto. | O que o cliente envia nunca é aceito sozinho. |
| Loja suspensa | O lojista de loja `suspensa` recebe 403 "Loja suspensa." em todo o painel; loja `pendente` continua acessível. `lojas_do_usuario` devolve o status (migração `0002_loja_suspensa_bloqueada`; o `resolvedor_acesso` lê só `id` e `status` de `tenants`). O status só é conferido depois do vínculo. `ativar` recusa a suspensa (409): reativar tem rota própria desde a etapa 7, fatia 2 (decisão 0011). | Decidido em 15/12/2026; `ativar` mudou em 22/12/2026. Quem não é da loja recebe o 403 genérico e não descobre a suspensão; a pendente precisa ser configurada antes da ativação. |
| Documento do lojista no Master | Toda resposta de loja do Master traz `documentoMascarado` (CPF mascarado, CNPJ inteiro). O completo só por `GET /master/lojas/:id/documento`, com a permissão `lojas.documento.ler` (administrador e financeiro). Cada consulta grava `loja.documento_revelado` na `auditoria_plataforma`, sem o documento; a negação fica auditada pelo `GuardEquipe`. | Decidido em 15/12/2026 (minimização da LGPD): só vê quem precisa, quando precisa, e fica registrado. |
| Negação do lojista auditada | Toda negação do `GuardLojista` (motivos `sem_vinculo`, `loja_suspensa`, `sem_permissao`) grava `acesso.negado` na `auditoria_plataforma`, com a rota e `loja_pedida`. O `app` não acessa a tabela: chama `registrar_negacao_lojista` (SECURITY DEFINER do `resolvedor_acesso`, migração `0003_negacao_lojista_auditada`), que só aceita esses motivos. O `resolvedor_acesso` só insere linhas `lojista`/`acesso.negado`, nas colunas necessárias. | Decidido em 15/12/2026. Tentativas de outra loja ficam visíveis ao Master, sem dar ao `app` leitura da auditoria nem gravação livre nela. A negação não vai para a `auditoria_loja` pedida: não expõe à loja quem tentou acessá-la. |
| Contexto | AsyncLocalStorage aberto por um interceptor global depois dos guards, com `run()` (nunca `enterWith`), imutável. Jobs: `executarJobDaLoja` (um `run()` por job; job sem loja falha antes do banco). Logs levam `tenant_id` e `request_id` pelo `mixin` do pino. | Contexto aberto antes do Fastify ler o corpo se perde; depois dos guards, o handler inteiro roda dentro dele. |
| Auditoria | `auditoria_loja` (por loja, particionada por mês: partição padrão e 24 meses criados na migração) e `auditoria_plataforma` (consultas e buscas do Master, negações de acesso). Só INSERT e SELECT. `dados` aceita só chaves de uma lista permitida, nunca e-mail, documento ou termo de busca. O lojista vê a equipe como "equipe de suporte", sem id. | Seção 6 (acesso auditado) e LGPD. |
| Partições | Grant só na tabela mãe; cada partição com RLS forçado e `REVOKE ALL` dos papéis da aplicação. | As políticas da mãe não valem para quem consulta a partição diretamente. |
| Outbox | `outbox_eventos` criada agora, com `UNIQUE (tenant_id, chave_idempotencia)`. Ativar loja grava `loja.ativada` na mesma transação. | A unicidade global serviria de oráculo entre lojas. |
| Ativação | Idempotente: `SELECT ... FOR UPDATE` + `UPDATE ... WHERE status <> 'ativa'`; só uma ativação gera evento, mesmo em paralelo. | Evita eventos duplicados. |
| SQL cru | Lint: `pg` só em `src/infra/banco`; `sql.raw`, `set_config(..., false)` e `SET app.` proibidos em todo `src`; `src/infra/plataforma` só nos módulos `master-*`. | Item 8 da seção 5. |
| Testes e2e | Postgres no Testcontainers (`apps/api/test/global-setup.ts`) com o mesmo `01-papeis.sh`, migrações pelo `migrador` e semente pelos papéis reais. Opção de banco já no ar com as variáveis `E2E_*`. O CI não tem mais o serviço Postgres. | Resolve a pendência da decisão 0001. |
| Semente | `pnpm --filter @ecommerce/api db:seed`: "Aurora Modas" e "Brisa Acessórios", dono e operador em cada uma, um usuário da equipe por papel (e um inativo). Recusa `NODE_ENV=production` e hosts fora do compose ou dos testes. | Dados marcados para os testes de isolamento. |
| Migrador | Recebe `CREATE` no banco: o migrador do Drizzle roda `CREATE SCHEMA IF NOT EXISTS`. | Sem isso, `db:migrate` falha. |

## Rotas

- Master (`@AcessoEquipe`): `POST /master/lojas`, `POST /master/lojas/:id/ativar`, `GET /master/lojas` (busca por nome, subdomínio ou documento), `GET /master/lojas/:id` (CPF sempre mascarado nas respostas), `GET /master/lojas/:id/documento` (`lojas.documento.ler`).
- Lojista (`@AcessoLojista`, cabeçalho `x-loja`): `GET /painel/loja`, `GET /painel/auditoria` (em páginas, com filtro por `autor`, desde a etapa 7, fatia 5b), `GET /painel/auditoria/:id`.

## Atualizar um banco local criado na Etapa 0

O `01-papeis.sh` só roda na primeira subida do volume. Duas opções:
- Recriar: `docker compose down -v && docker compose up -d` em `infra/` (apaga os dados locais).
- Manter o volume: como superusuário, criar `plataforma`, `sistema` e `resolvedor_acesso` como no script, conceder `CONNECT`, `USAGE` no schema e `CREATE` no banco ao `migrador`, e revogar os privilégios padrão antigos (`ALTER DEFAULT PRIVILEGES FOR ROLE migrador IN SCHEMA public REVOKE ... FROM app`).

Depois: `db:migrate` (com `MIGRATOR_DATABASE_URL`) e `db:seed` (com `DATABASE_URL` e `PLATAFORMA_DATABASE_URL`).

## Pendências

- ~~**Autenticação**~~: resolvido na decisão 0003 (15/12/2026).
- **Partições futuras:** rotina (pg_partman ou migração periódica) que cria os meses seguintes de `auditoria_loja` e aplica o mesmo `REVOKE` e RLS forçado. Sem ela, a partir de dezembro de 2028 os registros caem na partição padrão.
- ~~**Publicador do outbox**~~: feito na fatia 1 da 4b (16/12/2026), com `SISTEMA_DATABASE_URL` só no worker. Detalhes no plano da etapa 4 e na decisão 0006.
- ~~**Acesso assistido do suporte**~~: feito na etapa 7: API na fatia 5a e telas, com a faixa de aviso, na 5b (decisão 0011).
- ~~**Resolução Host → loja** para a vitrine~~: feita na fatia 1 da 4a (decisão 0005).
- **Typesense e R2:** itens 5 e 6 da suíte de isolamento, quando existirem.
- **Limite de negações:** um lojista autenticado pode gerar muitas linhas de `acesso.negado` (uma por requisição negada). Entrar com o limite de requisições no Redis.
- **Dúvida jurídica (LGPD):** prazo de retenção do IP e dos registros de auditoria. Não decidido no código; a definir com o jurídico.
- ~~**Réplicas**~~: resolvido em 15/12/2026. Suíte e2e e fumaça (`API_URL_EXTERNA=http://api.localhost:8080`) passaram com `--scale api=2 --scale worker=2` no compose de aplicações (47 testes).

## Revisão de segurança da implementação

Sem achados de gravidade alta. Corrigidos nesta etapa: filtro global de exceções (erro inesperado vira 500 genérico e o log leva só tipo, código e restrição, nunca a mensagem do Drizzle com parâmetros nem o `detail` do pg) e lint que proíbe `set_config`/`app.tenant_id` fora de `src/infra/banco/transacao.ts` e o pool do `app` fora de `src/infra/banco`.

Corrigidos depois da revisão (15/12/2026):
- `x-request-id`: o Fastify não aceita mais o cabeçalho como veio. `src/infra/http/opcoes-fastify.ts` usa o recebido só se tiver de 8 a 64 caracteres `[A-Za-z0-9._-]`; senão gera um UUID. API, worker e testes e2e usam as mesmas opções.
- IP do cliente: nova variável `TRUST_PROXY` (vazio = nenhum proxy confiável; número de saltos; ou lista de IPs, CIDRs e nomes do proxy-addr). `true` é recusado. No compose de aplicações vale `uniquelocal` (só o proxy na rede interna do Docker; a API não publica porta).
- Valores de `dados` na auditoria: além das chaves, os valores só podem ser identificadores (`^[a-z][a-z0-9_.:-]{0,63}$`), UUIDs, números finitos, booleanos, nulo ou listas de até 50 identificadores. E-mail, CPF e texto livre são recusados; a mensagem de erro traz só a chave.
- Worker com guard global (`GuardSomentePublica`): só rotas `@Publica` respondem; qualquer outra responde 403.
- O teste "toda rota declara acesso" ganhou um par que confere a presença do `GuardLojista` ou do `GuardEquipe` em cada rota de lojista ou da equipe.

Em aberto, a decidir: nenhum item (as três decisões foram tomadas em 15/12/2026 e estão na tabela de decisões).
