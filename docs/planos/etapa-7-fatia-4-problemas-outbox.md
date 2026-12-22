# Etapa 7, fatia 4: problemas do outbox

## Context
Um evento do outbox (cobrança, estorno, etiqueta, e-mail) que falha nas 8 tentativas, em cerca de 4 minutos, para de ser processado. Hoje só dá para ver isso no Redis, e não há como reenviar. Uma queda de 5 minutos de um provedor já basta para deixar vários eventos parados. É a pendência da decisão 0006.

**Resultado esperado:** a equipe vê no Master quais eventos falharam, de qual loja e por quê. Depois de resolver a causa, reenvia. O que não tem solução é descartado ou some em 30 dias.

**Decidido com o usuário em 22/12/2026:**
- Administrador e suporte veem e reenviam. **Só o administrador descarta.** Financeiro e somente leitura não veem a tela.
- Os problemas somem após **30 dias**, ou antes por descarte, com confirmação e auditoria. O registro continua em `outbox_eventos`.
- O aviso de eventos parados antes da fila (publicador ou Redis fora do ar) fica para depois, com o monitoramento.

## Decisões de desenho

| Tema | Escolha | Por quê |
|---|---|---|
| Fonte da lista | Os jobs `failed` da própria fila `eventos`. **A fila `eventos-problema` deixa de existir** | Ela só copia referências dos `failed`, e a cópia se perde se o worker cair no intervalo. Com uma fonte só, não há o que conciliar |
| Prazo | `removeOnFail` da fila `eventos` passa de 7 para 30 dias | O BullMQ já faz a limpeza. Os dados do evento são só ids e valores pequenos |
| Reenviar | `job.retry('failed', { resetAttemptsMade: true })` | Operação atômica do BullMQ, com 8 tentativas novas. Mesmo `jobId`, sem duplicar |
| Segurança do reenvio | Nada novo nos consumidores | Estorno e etiqueta conferem estado e marca; cobrança vencida não faz nada; e-mail tem prazo |
| Descartar | `job.remove()`, só se o job ainda estiver em `failed` | `remove()` também apagaria um job que já voltou para a fila |
| Ações simultâneas | Reenviar e descartar rodam em `transacaoGlobal` com `pg_advisory_xact_lock` | Impede que um descarte apague o que outra pessoa acabou de reenviar |
| Banco | **Sem migração.** O nome da loja vem de `tenants`, que a `plataforma` já lê | O papel `sistema` continua fora da API |
| Motivo | Código tirado de `failedReason` por lista de formatos aceitos; fora dela, `desconhecido` | Nenhum texto livre chega à tela. `dados` e `stacktrace` nunca saem na resposta |

## Passos

0. Copiar este plano para `docs/planos/etapa-7-fatia-4-problemas-outbox.md`. Skills `docker-subir-etapa` (Postgres e Redis), `novo-campo-ponta-a-ponta` e `novo-modulo-nestjs`.

1. **Contrato** (`packages/contratos/src`)
   - `acesso/acesso.ts`: `eventos.reenviar` (administrador e suporte; vale para ver e reenviar) e `eventos.descartar` (administrador).
   - `eventos/eventos.ts` (novo, exportado no `index.ts`):
     - Consulta com `pagina` e `porPagina` (padrão 20, até 50).
     - Item: `id`, `tipo`, `loja` (`id` e `nome`, ou null), `motivo`, `tentativas`, `criadoEm`, `falhouEm`, `reenviavel`.
     - Entrada das ações: `ids`, de 1 a 50, sem repetição. Resposta: `feitos`, `ignorados` e `naoProcessados`.

2. **Fila** (`apps/api/src/infra`)
   - `eventos/fila-eventos.ts` (novo): `criarFilaEventos(configuracao)`, com a criação que hoje está em `eventos-worker.module.ts` e o prazo de 30 dias. Worker e API usam a mesma função.
   - `despachante-eventos.ts`: o ouvinte `failed` só registra no log.
   - Remover `FILA_EVENTOS_PROBLEMA`, `NOME_FILA_EVENTOS_PROBLEMA` e os comentários que citam a fila.

3. **Módulo `apps/api/src/modules/master-eventos`**, no molde de `master-lojas`, registrado em `app.module.ts`. Fornece `FILA_EVENTOS` e a fecha no encerramento.
   - `GET /master/eventos-problema`: `getFailed` e `getFailedCount`, mais recentes primeiro. Validar cada job com `dadosJobEventoSchema`; o malformado aparece sem loja e com `reenviavel: false`. Uma consulta só para os nomes das lojas. Auditar `eventos.listados`.
   - `POST /master/eventos-problema/reenviar` e `/descartar`, com 200 e `no-store`. Para cada id:
     - Inexistente, fora de `failed` ou, no reenvio, malformado: conta em `ignorados`.
     - Senão, age no Redis e grava uma linha de auditoria.
     - Se o Redis falhar no meio, para, confirma o que já foi feito e devolve o resto em `naoProcessados`.
   - `motivo-evento.ts`: função pura que lê os formatos já usados: `provedor_pagamento:<codigo>`, `webhook_falso:<codigo>`, `evento inválido` e o resumo de `erroSaneado`.
   - Auditoria em `auditoria_plataforma`: `evento.reenviado` e `evento.descartado`, alvo `evento:<id>`. Aceitar as chaves `tipo` e `loja_id` em `infra/auditoria/auditoria.ts`.

4. **Tela** (`apps/master`)
   - Item "Problemas" no menu (`componentes/moldura.tsx`), só com `eventos.reenviar`. `layout.tsx` da rota no molde de `equipe/layout.tsx`.
   - `/problemas`: `ListaCartoes` com caixa de seleção, evento, loja (link para o detalhe), motivo, tentativas e data da falha, mais `Paginacao`.
   - Ações: "Selecionar todos desta página", "Reenviar" e "Descartar", os dois com `Confirmacao`. O descarte avisa que o evento não será processado.
   - Depois da ação: resumo do resultado, seleção limpa e lista recarregada. Avisar que o evento que falhar de novo volta à lista em alguns minutos.
   - Se a página ficar vazia, voltar para a anterior. Lista vazia: "Nenhum evento com problema."
   - `lib/eventos.ts`: nomes legíveis dos tipos e motivos conhecidos. Um tipo desconhecido aparece com o próprio código.

5. **Documentação**
   - `0011-painel-master.md`: seção da fatia 4 e próximas fatias (5a e 5b).
   - `0006-checkout-pedidos.md`: linha "Problemas", limite da linha 136 e pendência da linha 151.
   - `docs/integracoes/asaas.md`: a menção a `eventos-problema`.

Commit: "Master (7, fatia 4): problemas do outbox"

## Testes
- **Contratos:** quem tem cada permissão; limites e repetição em `ids`.
- **API, unidade:** `motivo-evento` com cada formato, e texto livre com e-mail ou CPF virando `desconhecido`.
- **e2e `test/master/eventos-problema` (novo):**
  - Consumidor que falha: aparece com loja e motivo; corrigido e reenviado, conclui e sai da lista.
  - Reenviar duas vezes: a segunda conta como ignorada, e o job roda uma vez.
  - O evento reenviado ganha as 8 tentativas.
  - Descartar um job que já voltou à fila não o apaga. Descartado, a linha segue em `outbox_eventos`.
  - Reenviar e descartar ao mesmo tempo: só uma das ações vale.
  - Suporte reenvia e recebe 403 ao descartar; financeiro e somente leitura recebem 403 em tudo; lojista não entra.
  - A resposta nunca traz `dados`, `stacktrace` ou mensagem crua. Cada ação fica auditada.
- **e2e `eventos/outbox`:** o caso do job sem loja válida passa a conferir o `failed` de `eventos`.
- **`apps/master`:** permissões, nomes de tipos e motivos, e resumo do resultado.

## Verificação
1. `pnpm turbo run lint typecheck test build --filter=...[origin/main]` e `pnpm format:check`.
2. `pnpm --filter @ecommerce/api test:e2e` com `master`, `eventos`, `isolamento` e `pagamentos`.
3. No navegador, com API, worker e Master no ar:
   - Desligar a integração de pagamento de uma loja entre o checkout e a cobrança, para gerar `provedor_pagamento:sem_integracao`. Se for difícil acertar o momento, pôr na fila local um evento que falhe.
   - Ver o evento em `/problemas`, religar a integração, reenviar e conferir que ele sai da lista.
   - Descartar outro. Entrar como suporte e conferir que não há "Descartar".
   - Repetir em 375 px e só pelo teclado.
4. Agente `seguranca-revisor` antes do commit; depois dele, skill `docker-parar-tudo`.

## Limites a registrar
- Só a fila `eventos` aparece. Falhas de `emails`, `tarefas`, `conciliacao`, `renovacao-frete` e `imagens` ficam fora.
- Evento parado antes da fila não aparece (decidido acima).
- Reenviar tarde nem sempre tem efeito: pedido vencido não é cobrado, e e-mail fora do prazo não sai.
- O BullMQ limpa os vencidos quando outro evento falha. Sem falha nova, um problema pode passar dos 30 dias.
- Os jobs que já estavam na fila antes do deploy mantêm o prazo de 7 dias, e a falha de um deles limpa por esse prazo.
- Se o banco falhar ao confirmar depois da ação no Redis, a ação vale sem a linha de auditoria.
- Se o Redis perder os dados, a lista se perde; os eventos continuam em `outbox_eventos`.
- A fila antiga `eventos-problema` pode sobrar no Redis local, sem efeito.

## Comando para depois do `/clear`
```
Implemente a etapa 7, fatia 4, seguindo o plano em C:\Users\gleid\.claude\plans\planeje-a-etapa-7-scalable-teacup-of-ae945f28-c802-4bf9-bc31-65ad5fbf790d.md
```
