---
name: docker-parar-tudo
description: Para todos os containers do Docker do projeto (compose de dependências, réplicas e sobras do Testcontainers) para liberar a máquina. Use SEMPRE logo depois de concluir uma implementação: revisão aprovada, testes passando e commit feito. Use também quando o usuário pedir para desligar ou liberar o Docker.
---
# Parar os containers ao fim da implementação

A máquina do desenvolvedor tem poucos recursos. Ao fim de cada implementação, nada do projeto fica rodando.

## Quando rodar
Só depois das três condições, nesta ordem: revisão aprovada (agente `seguranca-revisor`), testes do que mudou passando e commit feito. Se alguma falhou, não pare: o trabalho continua e os containers ainda servem. Se o usuário pedir explicitamente, pare a qualquer momento.

Antes de parar, confira que nenhum comando seu ainda usa os containers (teste em segundo plano, servidor de desenvolvimento aberto por `preview_start`). Encerre os servidores de desenvolvimento que você abriu (`preview_stop`) antes.

## Passos (na pasta `infra/`)
1. Parar o projeto inteiro, dependências e réplicas, preservando os volumes (os dados do banco continuam):
   ```powershell
   docker compose -f docker-compose.yml -f docker-compose.apps.yml stop
   ```
   Use `stop`, nunca `down -v`: `-v` apaga os volumes e o banco local. Só use `down` (remove os containers, mantém volumes) se o usuário pedir para limpar.
2. Parar as sobras do Testcontainers (Postgres de testes e2e que ficaram no ar):
   ```powershell
   docker ps -q --filter "label=org.testcontainers=true" | ForEach-Object { docker stop $_ }
   ```
3. Conferir o que sobrou:
   ```powershell
   docker ps --format "table {{.Names}}\t{{.Image}}\t{{.Status}}"
   ```
   Se restar algum container fora do projeto `ecommerce` e do Testcontainers, liste-o para o usuário e pergunte antes de pará-lo: pode ser de outro trabalho dele.

## Informar
Diga em uma linha o que foi parado e que nada do projeto ficou rodando. Lembre que o Docker Desktop continua aberto (a VM do WSL ainda usa memória) e que o usuário pode fechá-lo se não for usar o Docker tão cedo. Na próxima implementação, a skill `docker-subir-etapa` sobe só o necessário.
