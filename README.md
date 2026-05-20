# Axon Explorer

> A real-time, developer-first EVM blockchain explorer. The axon between chain signals and your code.

Open-source. Self-hostable. MIT-licensed.

- **Live event stream** — every decoded log from Ethereum mainnet, streaming to your browser over WebSocket. Filter by contract, address, or event name. Reorg-aware. Reconnect-with-cursor.
- **First-class TypeScript SDK** — `@axon/sdk` on npm. Everything the web app can show, the SDK can query. v2 features pre-typed so future releases ship additively.

## Repository layout

```
indexer/   Rust async indexer (alloy + tokio + sqlx). Chain → Postgres + Redis.
api/       TypeScript REST + WebSocket service (Hono). Read-only.
sdk/       @axon/sdk — typed TypeScript client for REST and WebSocket.
web/       Next.js 14 explorer UI + user portal.
deploy/    Docker Compose stack and Dockerfiles for self-hosting.
docs/      SPECS, ARCHITECTURE, MONOREPO, ABOUT, diagrams.
```

For agent-facing operating instructions, see [AGENTS.md](./AGENTS.md). For the structural decisions behind this layout, see [docs/MONOREPO.md](./docs/MONOREPO.md).

## Status

Pre-v1 scaffold. No functional code yet. See [docs/SPECS.md](./docs/SPECS.md) for v1 scope and [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for the technical design.

## Quickstart (development)

```sh
pnpm install              # install TS workspace deps
cargo check               # check the Rust indexer compiles
cp deploy/env.example .env
docker compose -f deploy/docker-compose.dev.yml up -d   # Postgres + Redis
```

Then, in separate terminals:

```sh
pnpm --filter @axon/sdk build        # build the SDK
pnpm --filter axon-explorer-api dev  # run the API on :8080
pnpm --filter axon-explorer-web dev  # run the web app on :3000
cargo run -p axon-explorer-indexer   # run the indexer
```

## License

MIT. Copyright (c) 2026 Leo Manfio.
