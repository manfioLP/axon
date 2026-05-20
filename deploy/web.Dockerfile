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
COPY web ./web
RUN pnpm --filter @axon/sdk build \
 && pnpm --filter axon-explorer-web build

FROM node:20-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000

# Next.js standalone output bundles everything needed to run.
COPY --from=builder /build/web/.next/standalone ./
COPY --from=builder /build/web/.next/static ./web/.next/static
COPY --from=builder /build/web/public ./web/public

EXPOSE 3000
USER node
CMD ["node", "web/server.js"]
