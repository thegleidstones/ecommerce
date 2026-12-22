# Etapa 6, fatia 2b: e-mail de contato da loja

## Context
Os e-mails do pedido saem de um endereço da plataforma e dizem: "Este e-mail não recebe respostas. Para falar com a loja, use os contatos do site dela". Só que o site da loja não mostra contato nenhum, e a página do pedido também manda "fale com a loja" sem dizer como. O comprador fica sem canal. Esta fatia cria um e-mail de contato opcional, preenchido no painel. Ele recebe as respostas dos e-mails (`Reply-To`) e aparece no site.

**Decidido com o usuário:**
- 21/12/2026: o contato é um campo novo e opcional, e não o e-mail do remetente do frete.
- 22/12/2026: aparece no **rodapé da loja e na página do pedido**.
- 22/12/2026: **dono e gerente** editam.

Atravessa contrato, banco, API, worker, painel e loja (skill `novo-campo-ponta-a-ponta`). Ficam de fora: busca, feeds, fiscal e importação (não usam o dado) e o Master.

## Decisões de desenho
| Ponto | Escolha | Por quê |
|---|---|---|
| Onde guardar | Tabela nova `contato_loja`, uma linha por loja, `email` nulo = sem contato | O papel `app` só lê `tenants`; abrir escrita ali exporia a linha do status e do subdomínio. Mesmo molde de `frete_loja`. |
| Rotas | `GET` e `PUT /painel/loja/contato`, corpo `{ email: string \| null }` | `null` limpa. Repetir o mesmo valor não grava nada. |
| Permissão | Nova `loja.editar` (dono e gerente) no `PUT`; `loja.ler` no `GET` | `aparencia.editar` tem outro sentido. O endereço já é público. |
| Site atualizado | Evento `loja.contato_alterado`, que apaga o cache da vitrine | Mesmo caminho de `tema.publicado`; sem ele, só o TTL de 60 s. |
| Evento e auditoria | Nunca levam o endereço; a auditoria diz só `definido`, `alterado` ou `removido` | O e-mail pode ser pessoal. |
| Contrato da vitrine | `emailContato: z.string().nullable().default(null)` | Loja nova com API antiga, ou cache antigo, continua funcionando. Sem revalidar o formato na leitura: um valor estranho não derruba o site. |
| `Reply-To` | `reply_to: [email]`, só o endereço; sem contato, o campo não é enviado | Formato confirmado na documentação do Resend. Sem o nome da loja, não há texto livre no cabeçalho. |
| Sem contato | O e-mail diz só que não recebe respostas; o site não mostra nada | Tira a frase falsa sobre "os contatos do site". |
| Confirmar que o endereço é da loja | Não nesta fatia; o painel mostra o endereço salvo e avisa que ele fica público | Exigiria e-mail ao lojista (fatia 3). Vira limite conhecido. |

## Implementação

**0. Início.** Copiar este plano para `docs/planos/etapa-6-fatia-2b-contato-loja.md`. Skill `docker-subir-etapa` (Postgres e Redis).

**1. Contrato** (`packages/contratos/src`)
- `lojas/lojas.ts`: `contatoLojaSchema` = `z.strictObject({ email: emailSchema.nullable() })`, para o corpo e a resposta, reusando `emailSchema` de `auth/auth.ts` (conferir se não cria import circular).
- `acesso/acesso.ts`: `loja.editar` na lista, no comentário e nos papéis dono e gerente.
- `vitrine/vitrine.ts`: `emailContato` em `lojaVitrineSchema`.

**2. Banco** (skill `nova-tabela-multitenant`): `schema/contato-loja.ts`, exportado em `schema/index.ts`, e migração `0031_contato_loja`, no molde da parte de `frete_loja` em `0025_frete_base.sql`.
- `tenant_id` (PK e FK), `email text` nulo e `marcasDeTempo`. CHECK: nulo, ou de 3 a 254 caracteres, sem espaço nem caractere de controle e com `@`.
- RLS ativo e forçado, política `tenant_isolation` `TO app`, `GRANT SELECT, INSERT`, `GRANT UPDATE (email)`, sem DELETE, e trigger de `updated_at`.

**3. API** (`apps/api/src/modules`)
- `painel-loja/contato-loja.service.ts` (novo) e duas rotas em `painel-loja.controller.ts`, com `ValidacaoZod` e `no-store`. Seguir `DadosEnvioService.salvar`: ler com `for update`, sair se nada mudou, gravar com `onConflictDoUpdate`, evento e auditoria na mesma transação.
- Evento (skill `novo-evento-outbox`): `gravarEventoOutbox` com `agregadoId` = loja, `dados: {}` e chave `loja.contato_alterado:<updated_at ISO>`, como em `produto.atualizado`. Somar o tipo a `TIPOS_QUE_INVALIDAM_VITRINE`.
- Auditoria: ação `loja.contato_alterado`.
- `vitrine/vitrine.service.ts`: mais um `leftJoin` em `loja()`. `invalidacao-vitrine.consumidor.ts`: só o tipo novo.

**4. E-mails** (`apps/api/src/modules/emails`)
- `emails-pedido.service.ts`: `dadosBase` lê também o contato, com `leftJoin`, e os cinco tipos passam `responderPara` para a mensagem. Juntar remetente e `responderPara` num só auxiliar, para não repetir nos quatro métodos `montar*`.
- `provedor-email.ts`: `responderPara: string | null` em `MensagemEmail`. `provedor-email-resend.ts`: inclui `reply_to` só quando houver. O falso não muda.
- `modelos/base.ts`: `RODAPE` vira função do contato, no HTML (com `escapar`) e no texto:
  - com contato: "Para falar com a loja, responda a este e-mail ou escreva para X."
  - sem contato: "Este e-mail não recebe respostas."
- Contato trocado entre duas tentativas muda o corpo. O Resend responde 409 `invalid_idempotent_request`, que o adaptador já trata como enviado. Nada a mudar.

**5. Painel** (`apps/painel/src`)
- Tela nova `app/(painel)/loja/` (`page.tsx` e `dados-loja.tsx`), item de menu "Dados da loja" em `componentes/moldura.tsx`, com permissão `loja.editar`. Sem a permissão, aviso como o de Integrações.
- `lib/contato-loja.ts`: ler, salvar e o schema do formulário, em que campo vazio vira `null`.
- Um campo, "E-mail de contato (opcional)", com `Campo`, `Botao`, `Aviso` e `aplicarProblemasDaApi`, no molde de `integracoes/dados-envio.tsx`. Dica: "Aparece no site da loja e recebe as respostas dos e-mails do pedido. Fica público: prefira um endereço da loja." Se estiver vazio, aviso de que o comprador não tem como responder.
- Falha ao carregar não mostra formulário vazio por cima do dado salvo.

**6. Loja** (`apps/loja/src`)
- `componentes/contato-loja.tsx` (novo): link `mailto:` com o endereço em `encodeURIComponent`, mantendo o `@`; sem contato, não renderiza nada.
- `componentes/rodape.tsx`: nos três modelos. `app/(checkout)/pedido/[id]/page.tsx`: "Fale com a loja: X" antes de "Voltar à loja", sempre visível. Ajustar `globais.css`: endereço longo quebra a linha em 375 px e o link tem área de toque adequada.
- Prévia da Aparência no painel: não muda (é ilustrativa).

**7. Documentação**
- `docs/decisoes/0010-email.md`: seção da 2b, linha "Resposta" da fatia 1 marcada como substituída, limites e próximas fatias.
- `docs/integracoes/resend.md` (`reply_to`), `docs/decisoes/0005-vitrine-carrinho.md` (campo e evento) e o roteiro em `docs/planos/etapa-5-pagamentos-frete-fiscal.md`.
- **Dúvida para o jurídico:** o comércio eletrônico tem regras sobre o que o site precisa informar (Decreto 7.962/2013: identificação, endereço e contato). Conferir se o e-mail pode seguir opcional e se faltam nome, CNPJ e endereço no rodapé. O código não decide isso.

## Testes
- **Contrato:** e-mail normalizado, `null` aceito, vazio, inválido e com quebra de linha recusados; `loja.editar` só para dono e gerente; `lojaVitrineSchema` sem o campo dá `null`.
- **Modelos e adaptador (unitários):** rodapé com e sem contato, no HTML e no texto; contato escapado; `reply_to` presente só com contato.
- **`test/emails/emails.e2e.spec.ts`:** com contato, sai `reply_to`; sem contato, o campo não existe; o contato da loja B nunca aparece no e-mail da A; contato trocado depois de uma resposta perdida não duplica o e-mail. Somar `reply_to` a `EmailRecebido` em `test/apoio/resend-falso.ts` e mostrá-lo em `demonstracao-resend.ts`.
- **`test/painel-loja/contato.e2e.spec.ts` (novo):** definir, trocar, limpar e repetir (sem evento nem auditoria a mais); operador e somente leitura recebem 403 no `PUT`; nem o evento nem a auditoria têm o endereço; duas gravações simultâneas na primeira vez não dão erro 500.
- **`test/isolamento/banco.e2e.spec.ts`:** `contato_loja` na matriz, na lista de tabelas com RLS e na de UPDATE, mais o teste entre lojas. As rotas novas entram sozinhas em `api.e2e.spec.ts`.
- **`test/vitrine/vitrine.e2e.spec.ts`:** `emailContato` na lista fechada de campos (linha 66) e o valor da loja certa. `consumidores.spec.ts`: o tipo novo apaga o cache.
- **Painel:** `lib/contato-loja.spec.ts` (vazio vira `null`).

## Verificação
1. `pnpm turbo run lint typecheck test build --filter=...[origin/main]` e `pnpm format:check`.
2. e2e: `emails`, `painel-loja`, `isolamento`, `vitrine`, `aparencia` e `eventos`.
3. Ponta a ponta local, com `demo:resend`: definir o contato da Aurora no painel, conferir que o rodapé muda em segundos, comprar, ver o `reply_to` e o rodapé do e-mail e o contato na página do pedido. Limpar o contato e repetir. Loja, pedido e painel a 375 px, com um endereço longo.
4. Agente `seguranca-revisor` → correções → testes de novo → commit local "E-mail (6, fatia 2b): contato da loja", sem push → skill `docker-parar-tudo`.

## Limites conhecidos (registrar na 0010)
- **Endereço não confirmado:** um erro de digitação manda as respostas do comprador, com os dados do pedido citados, para outra pessoa. Confirmar por e-mail depende da fatia 3.
- **Golpe com o nosso domínio:** a resposta passa a chegar ao lojista. Reforça a condição já registrada para liberar o autocadastro de lojas.
- **Endereço que o Resend recuse:** os e-mails daquela loja virariam `falhou` (422). O formato conferido no contrato torna isso improvável.
- **Robôs de spam:** o endereço fica público no site.
- **Cloudflare:** a proteção que esconde e-mails (Email Address Obfuscation) reescreve o link e depende de um script que a CSP da loja pode bloquear. Conferir e desligar na zona das lojas antes dos pilotos.
- **Deploy:** migração antes da API e do worker. Loja e API podem estar em versões diferentes.

## Próxima fatia
**2c, webhook do Resend:** devolução e reclamação (esboço em `docs/planos/etapa-6-fatia-2a-emails-entrega.md`).

## Como executar (sessão nova, depois do `/clear`)
```
Implemente a etapa 6, fatia 2b, seguindo o plano em C:\Users\gleid\.claude\plans\planeje-a-etapa-6-silly-haven-of-e0e83ba0-977c-4e10-bbde-cda83f9cc66c.md
```
