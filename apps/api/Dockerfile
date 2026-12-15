# syntax=docker/dockerfile:1
# Imagem da API e do worker (mesma imagem, comandos diferentes). Contexto de build: raiz do monorepo.
#   API:    node dist/main.js   (padrão)
#   Worker: node dist/worker.js
ARG NODE_VERSION=26

FROM node:${NODE_VERSION}-alpine AS base
# O Node 25+ não traz mais o Corepack: instala a versão do pnpm fixada no repositório.
RUN npm install -g pnpm@12.29.0 turbo@2.11.15 && npm cache clean --force

FROM base AS poda
WORKDIR /repo
COPY . .
RUN turbo prune @ecommerce/api --docker

FROM base AS build
WORKDIR /repo
COPY --from=poda /repo/out/json/ .
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile
COPY --from=poda /repo/out/full/ .
RUN turbo run build --filter=@ecommerce/api
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm --filter=@ecommerce/api deploy --prod --legacy /app

FROM node:${NODE_VERSION}-alpine AS execucao
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
USER node
EXPOSE 3000
STOPSIGNAL SIGTERM
CMD ["node", "dist/main.js"]
