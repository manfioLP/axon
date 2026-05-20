# syntax=docker/dockerfile:1.7

FROM node:20-bookworm-slim AS builder
WORKDIR /build
RUN corepack enable

COPY package.json pnpm-lock.yaml* pnpm-workspace.yaml ./
COPY sdk/package.json sdk/package.json
COPY api/package.json api/package.json
COPY web/package.json web/package.json
RUN pnpm install --frozen-lockfile=false

COPY sdk ./sdk
COPY api ./api
RUN pnpm --filter @axon/sdk build \
 && pnpm --filter axon-explorer-api build

FROM node:20-bookworm-slim AS runtime
WORKDIR /app
RUN corepack enable
ENV NODE_ENV=production

COPY --from=builder /build/package.json /build/pnpm-workspace.yaml ./
COPY --from=builder /build/sdk/package.json sdk/package.json
COPY --from=builder /build/sdk/dist sdk/dist
COPY --from=builder /build/api/package.json api/package.json
COPY --from=builder /build/api/dist api/dist
RUN pnpm install --prod --frozen-lockfile=false --filter axon-explorer-api...

EXPOSE 8080
USER node
CMD ["node", "api/dist/index.js"]
