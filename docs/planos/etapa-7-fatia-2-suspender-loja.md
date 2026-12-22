# Etapa 7, fatia 2: suspender e reativar loja

## Context
O banco já aceita a loja `suspensa`: o painel responde 403 "Loja suspensa." (`guard-lojista.ts`) e a vitrine responde 404 (`guard-vitrine.ts`). Mas nenhuma rota suspende, e `ativar` reabre uma suspensa sem distinção. As decisões 0005, 0006 e 0009 deixaram pendências à espera desta rota.

**Resultado esperado:** um administrador suspende uma loja com motivo e a reativa pelo Master. A vitrine e o painel fecham na hora, o dinheiro que entrou continua sendo confirmado e o dono é avisado por e-mail.

**Decidido com o usuário em 22/12/2026:**
- A vitrine inteira dá 404, inclusive a página do pedido.
- O motivo é obrigatório, de lista fixa, e só a equipe o vê.
- O dono recebe e-mail na suspensão e na reativação, sem o motivo.

## Decisões de desenho

| Tema | Escolha | Por quê |
|---|---|---|
| Permissão | `lojas.suspender`, só do administrador, para as duas rotas | Separada de `lojas.ativar` |
| Transições | `ativa` → `suspensa` → `ativa`. Pendente em qualquer das duas rotas: 409 | A pendente nem está no ar |
| `ativar` numa suspensa | Passa a dar 409. **Muda a decisão 0002** | Reativar tem rota, permissão e evento próprios |
| Repetição | Suspender uma suspensa, ou reativar uma ativa, devolve a loja sem novo evento e sem trocar o motivo | Idempotente, com `FOR UPDATE` como em `ativarNoBanco` |
| `ativadaEm` | Não muda na reativação | Continua sendo a data da ativação |
| Motivos | `falta_pagamento`, `violacao_termos`, `suspeita_fraude`, `pedido_lojista`, `outro` | Sem texto livre, que poderia trazer dado pessoal |
| Onde o motivo aparece | `tenants`, resposta do Master e `auditoria_plataforma`. **Nunca** em `auditoria_loja`, evento, log ou e-mail | `GET /painel/auditoria` devolve `dados` inteiro ao lojista |
| Pedidos, webhooks, expiração, conciliação, estornos, rastreio e renovação do frete | Continuam, sem mudança de código | Nenhum olha o status da loja. O dinheiro entrou, e a suspensão é reversível |
| Pedido aguardando pagamento | Não é cancelado: é pago ou expira no prazo normal | |
| Cache | Limpo depois do commit e de novo pelo worker, a partir do evento | Uma leitura simultânea poderia regravar `ativa` por até 300 s |

## Passos

0. Copiar este plano para `docs/planos/etapa-7-fatia-2-suspender-loja.md`. Usar as skills `docker-subir-etapa` (Postgres e Redis), `novo-campo-ponta-a-ponta` e `novo-evento-outbox`.

1. **Contrato** (`packages/contratos`)
   - `lojas/lojas.ts`: `motivoSuspensaoSchema`, `suspenderLojaEntradaSchema` (`{ motivo }`) e, em `lojaRespostaSchema`, `suspensao: { em, motivo } | null`. `lojaPainelRespostaSchema` não muda.
   - `acesso/acesso.ts`: `lojas.suspender`, com teste por papel.

2. **Banco**: migração `0040` gerada pelo Drizzle, em `schema/tenants.ts`
   - Colunas `suspensa_em` e `motivo_suspensao`, ambas nulas por padrão.
   - CHECK dos motivos e CHECK de que as duas estão preenchidas só quando `status = 'suspensa'`.
   - Sem preenchimento de dados antigos: nenhuma rota suspendia. Se houver uma suspensa feita à mão, a migração falha e avisa.
   - Ajustar os testes que gravam `suspensa` direto: `isolamento/api.e2e.spec.ts` e `vitrine/vitrine.e2e.spec.ts`.

3. **API** (`modules/master-lojas`)
   - `POST /master/lojas/:id/suspender` e `POST /master/lojas/:id/reativar`, com 200 e `no-store`.
   - Uma transação só (`transacaoNaLoja`): trava a loja, atualiza, grava o evento (`loja.suspensa` ou `loja.reativada`, com `dados: { tenantId }`), `auditoria_loja` (só os status e o id do evento) e `auditoria_plataforma` (com o motivo na suspensão).
   - `paraLojaResposta` devolve `suspensao`; `ativar` recusa a suspensa.

4. **Cache da vitrine**
   - `ResolucaoLojaService.invalidar(subdominio, tenantId)` apaga também `tenant:<id>:vitrine`. Não é preciso apagar `host:vitrine:<host>`: só guarda o id, e sem os dados a loja consulta a API de novo (`apps/loja/src/lib/api-vitrine.ts`).
   - Consumidor novo `InvalidacaoLojaConsumidor` para os dois eventos: lê o subdomínio sob RLS e chama `invalidar`. Registrar em `worker.module.ts` antes dos de e-mail, com `ResolucaoLojaService` disponível no worker sem importar `VitrineModule`.

5. **E-mails**, no caminho dos avisos que já existe
   - `loja_suspensa` e `loja_reativada` em `tipoAvisoLojistaSchema` (`infra/filas/filas.ts`) e em `AVISO_DO_EVENTO`.
   - Só para o papel `dono`, conferido ao enfileirar e de novo no envio.
   - `EmailsAvisoService`: só envia se o status atual ainda corresponde ao aviso e o evento tem até 12 h. A data vem de `outbox_eventos.criado_em`, lida por `eventoId` e pela loja; `preparar` passa a receber o `eventoId`.
   - `modelos/avisos-lojista.ts`: a suspensão diz que o site e o painel estão fechados, que pagamentos já feitos continuam sendo confirmados e que o dono deve falar com a equipe da plataforma. Sem botão. A reativação leva ao painel. O rodapé cita só o dono.

6. **Master** (`apps/master`)
   - `lib/lojas.ts`: `acoesDaLoja` ganha `suspender` (só ativa) e `reativar` (só suspensa). `lib/textos.ts`: rótulos dos motivos.
   - `detalhe-loja.tsx`: "Suspensa em" e "Motivo" nos dados. Suspender pede o motivo num `select` e confirma, explicando o efeito; reativar só confirma. Extrair do bloco de ativação um componente de confirmação com o mesmo controle de foco, usado pelas três ações.

7. **Painel do lojista** (`apps/painel/src/lib/sessao.tsx`)
   - Se a loja escolhida está `suspensa`, mostrar uma tela única ("Loja suspensa. Fale com a equipe da plataforma."), com "Sair" e, se houver outras lojas, "Trocar loja". Hoje cada página abriria com erro.

8. **Documentação**
   - 0011: seção da fatia 2 e linha "Ativar". 0002: linha "Loja suspensa". 0010: os dois avisos.
   - Dar como resolvidas as pendências de suspensão em 0005, 0006 e 0009 (a renovação do frete continua). A troca de subdomínio segue pendente.

Commit: "Master (7, fatia 2): suspender e reativar loja"

## Testes
- **Contrato e unidade:** motivos, permissão por papel, `acoesDaLoja` por status, `avisoDoEvento` e modelos dos e-mails (sem o motivo).
- **e2e do Master:** suspender e reativar; cinco chamadas em paralelo geram um evento; 409 da pendente e do `ativar` numa suspensa; 400 sem motivo; 403 dos outros papéis; 404; `ativadaEm` preservado.
- **Sigilo do motivo:** depois de reativar, não aparece em `GET /painel/auditoria`, `GET /painel/loja`, sessão do lojista nem outbox.
- **Vitrine:** loja em cache como ativa dá 404 logo após suspender e volta logo após reativar. O consumidor apaga uma entrada `ativa` regravada.
- **Dinheiro:** numa loja suspensa, um pagamento é confirmado e um pedido vencido expira.
- **E-mails:** só o dono recebe; o aviso é ignorado se a loja já mudou de estado ou passou de 12 h.
- **Isolamento:** suspender A não afeta B nem o cache de B.

## Verificação
1. `pnpm turbo run lint typecheck test build --filter=...[origin/main]` e `pnpm format:check`.
2. `pnpm --filter @ecommerce/api test:e2e` com `isolamento`, `vitrine`, `emails` e `pedidos`.
3. No navegador, com API, worker, `demo:resend`, loja, painel e Master:
   - Abrir a vitrine da Aurora, suspender e recarregar: 404. Conferir o painel do dono e o e-mail.
   - Reativar: a vitrine e o painel voltam, e o segundo e-mail sai. A Brisa não muda.
   - Entrar como suporte: vê o motivo, sem os botões. Repetir em 375 px e só pelo teclado.
4. Agente `seguranca-revisor` antes do commit; depois do commit, skill `docker-parar-tudo`.

## Limites a registrar
- Com o painel fechado, o lojista não envia pedidos já pagos nem devolve dinheiro. A equipe só poderá ajudar com o acesso assistido (fatia 5).
- Os links do pedido nos e-mails ao comprador dão 404 durante a suspensão.
- Os outros avisos ao lojista, como "pedido pago", continuam saindo, com links para o painel fechado.
- Uma compra que já passou pelo guard no instante da suspensão ainda é concluída.
- Com o Redis fora do ar, a vitrine pode seguir aberta até o cache vencer (até 300 s).
- O e-mail não traz contato da plataforma: não há endereço de suporte configurado.
- O papel `app` consegue ler o motivo da própria loja em `tenants`; nenhuma rota do painel ou da vitrine o devolve.

## Comando para depois do `/clear`
```
Implemente a etapa 7, fatia 2, seguindo o plano em C:\Users\gleid\.claude\plans\planeje-a-fatia-2-curried-map-of-71540989-9c8f-407d-9515-52427a72f1f7.md
```
