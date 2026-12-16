---
name: novo-evento-outbox
description: Adiciona um novo evento de domínio ao padrão outbox (gravação transacional, publicação e consumidor idempotente). Use quando um fato (pedido pago, nota autorizada etc.) precisar disparar trabalho assíncrono.
---
# Novo evento com outbox

Leia docs/ARQUITETURA.md (seção 9). Modelo da tabela e da consulta em `outbox.sql`.

## Passos
1. Defina o evento: `tipo` (ex.: `pedido.pago`), `agregado_id` e o conteúdo mínimo em `dados` (ids, não objetos grandes).
2. Grave o evento NA MESMA transação que altera o dado de negócio. Se a transação falhar, nenhum dos dois existe.
3. A chave de idempotência é determinística (por exemplo `pedido.pago:<pedido_id>`) e é UNIQUE: repetir o fato não duplica o evento.
4. O publicador roda como processo de sistema, com papel próprio que enxerga todas as lojas (nunca o papel da API). Lê pendentes com `FOR UPDATE SKIP LOCKED`, publica na fila e marca como publicado.
5. A ordem entre eventos não é garantida, nem a do mesmo agregado (decisão 0006). O consumidor é guardado pelo estado: relê o estado atual sob RLS e só age se a transição faz sentido (ex.: a nota não é emitida se o pedido ainda não está pago; `pedido.pago` sobre pedido já pago não faz nada). Registre o consumidor em `EventosWorkerModule.registrar([...])` no `worker.module.ts`, com os tipos exatos.
6. O consumidor é idempotente: registra o evento processado e usa o número do pedido como referência nas APIs externas. Todo job carrega `tenantId`.
7. Falhas repetidas vão para a fila de problemas, visível no painel Master, com opção de reprocessar.
8. Testes: transação que falha não deixa evento; evento duplicado não gera efeito duplicado; eventos fora de ordem não mudam o resultado; consumidor reprocessando com segurança.
9. Se o evento alimenta anúncios, notificações ou marketplaces, confira o `event_id` usado para deduplicar nas plataformas.
