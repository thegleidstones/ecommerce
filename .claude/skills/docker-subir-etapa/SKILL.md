---
name: docker-subir-etapa
description: Sobe só os containers do Docker que a implementação atual vai usar (Postgres, Redis, MinIO, Typesense, réplicas). Use SEMPRE no início de uma nova implementação, fatia ou tarefa que precise de banco, fila, armazenamento, busca ou testes e2e, antes do primeiro comando que dependa deles.
---
# Subir os containers da etapa

A máquina do desenvolvedor tem poucos recursos. Suba o mínimo que a tarefa precisa, nunca o compose inteiro "por garantia". Todos os comandos rodam na pasta `infra/`.

## 1. Ver o que já está no ar
```powershell
docker ps --format "table {{.Names}}\t{{.Status}}"
```
Se o Docker não responder, peça ao usuário para abrir o Docker Desktop e espere a confirmação. Não tente iniciá-lo por conta própria.

## 2. Escolher os serviços pela tarefa
| A tarefa envolve | Serviços |
|---|---|
| Só contratos, tipos, lint, testes unitários, telas sem API | nenhum (não suba nada) |
| API, worker, migração, seed, `pnpm --filter @ecommerce/api dev` | `postgres redis` |
| Testes e2e da API (o Postgres sobe pelo Testcontainers) | `redis` (e `postgres` só se também for rodar a API, o seed ou migrações) |
| Imagens, uploads, armazenamento (R2/MinIO), testes e2e de imagens | acrescente `minio minio-init` |
| Busca e indexação (Typesense) | acrescente `typesense` |
| Painel ou loja contra a API local | os da API (`postgres redis`, mais `minio minio-init` se a tela mostra imagens) |
| Validação com réplicas (fumaças) | o comando de réplicas do `CLAUDE.md` (sobe tudo, inclusive `docker-compose.apps.yml`); use só nessa etapa e pare logo após |

Na dúvida entre dois níveis, comece pelo menor e acrescente o serviço quando um teste ou comando acusar a falta dele.

## 3. Subir e esperar ficarem saudáveis
```powershell
docker compose up -d --wait postgres redis
```
Troque a lista pelos serviços escolhidos. `--wait` espera os health checks. `minio-init` roda e termina sozinho: não espere por ele com `--wait`, suba-o junto com `minio` sem a flag ou em um segundo comando (`docker compose up -d minio minio-init`).

Containers de outros serviços que já estejam no ar e a tarefa não use: avise o usuário e pergunte se pode pará-los (`docker compose stop <serviço>`). Não pare containers fora do projeto `ecommerce` sem perguntar.

## 4. Informar
Diga em uma linha quais serviços subiram e por quê (ex.: "Subi postgres e redis: a fatia mexe na API e roda e2e."). Ao terminar a implementação, a skill `docker-parar-tudo` desliga tudo.
