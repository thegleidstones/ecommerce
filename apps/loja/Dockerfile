# syntax=docker/dockerfile:1
# Imagem da loja (vitrine, Next.js standalone). Contexto de build: raiz do monorepo.
# Sem estado local: o cache dos dados fica no Redis (REDIS_URL) e a configuração só vem do ambiente,
# lida na primeira requisição (o build não precisa das chaves).
ARG NODE_VERSION=26

FROM node:${NODE_VERSION}-alpine AS base
RUN npm install -g pnpm@12.29.0 turbo@2.11.15 && npm cache clean --force

FROM base AS poda
WORKDIR /repo
COPY . .
RUN turbo prune @ecommerce/loja --docker

FROM base AS build
WORKDIR /repo
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=poda /repo/out/json/ .
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile
COPY --from=poda /repo/out/full/ .
RUN turbo run build --filter=@ecommerce/loja

FROM node:${NODE_VERSION}-alpine AS execucao
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3002 \
    HOSTNAME=0.0.0.0
WORKDIR /app
# O standalone já traz só as dependências usadas (rastreadas a partir da raiz do monorepo).
COPY --from=build --chown=node:node /repo/apps/loja/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/loja/.next/static ./apps/loja/.next/static
USER node
EXPOSE 3002
# O servidor do Next termina as requisições em andamento ao receber SIGTERM.
STOPSIGNAL SIGTERM
CMD ["node", "apps/loja/server.js"]
