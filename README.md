# Axon Explorer

> A real-time, developer-first EVM blockchain explorer. The axon between chain signals and your code.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![npm version](https://img.shields.io/npm/v/@axon/sdk)](https://www.npmjs.com/package/@axon/sdk)
[![Live](https://img.shields.io/badge/live-axon--explorer.poldo.pro-7dd3fc)](https://axon-explorer.poldo.pro)

**[Live explorer](https://axon-explorer.poldo.pro)** &nbsp;·&nbsp; **[About](https://axon-explorer.poldo.pro/about)** &nbsp;·&nbsp; **[SDK docs](https://axon-explorer.poldo.pro/docs)** &nbsp;·&nbsp; **[Architecture](https://axon-explorer.poldo.pro/architecture)** &nbsp;·&nbsp; **[Roadmap](https://axon-explorer.poldo.pro/roadmap)**

---

Axon Explorer is an open-source EVM blockchain explorer with two distinguishing properties:

1. **Real-time by default.** Decoded events stream from the chain to the browser over WebSocket. No polling, no refresh button. The page moves because the chain moves.
2. **Developer-first.** Everything the explorer can show is available through `@axon/sdk` — a typed TypeScript client. The SDK is the public contract, designed from day one.

Built for Ethereum mainnet at the reference instance. The codebase is EVM-agnostic — deploy your own against any EVM chain via configuration.

---

## Repo structure

This is a monorepo. The pieces compose into one product but are independently understandable.

```
axon-explorer/
├── indexer/          # Rust. Reads the chain, decodes, writes to Postgres, publishes to Redis.
├── api/              # TypeScript (Hono). Reads from Postgres + Redis. Serves REST and WebSocket.
├── sdk/              # TypeScript. Published as @axon/sdk on npm. Wraps the API.
├── web/              # Next.js 14. The explorer UI and the user portal.
├── docs/
│   ├── SPECS.md          # Product specification
│   ├── ARCHITECTURE.md   # Technical architecture
│   ├── ABOUT.md          # Content for the /about page
│   ├── architecture.json # Source of truth for the diagram
│   ├── architecture.html # Interactive architecture diagram
│   └── roadmap.html      # Visual roadmap
├── deploy/
│   ├── docker-compose.yml    # Full stack for self-hosting
│   └── env.example           # Environment variable template
└── README.md         # this file
```

The `indexer` and `api` talk through Postgres (durable) and Redis (pub/sub). The `sdk` talks to the `api` over HTTP and WebSocket. The `web` app uses the `sdk` internally — meaning the website is itself an SDK consumer, which forces the SDK surface to be complete.

---

## Quick start (self-host)

You need: Docker, Docker Compose, an Ethereum RPC endpoint (Alchemy free tier works).

```sh
git clone https://github.com/manfioLP/axon-explorer.git
cd axon-explorer
cp deploy/env.example .env
# Edit .env: at minimum set RPC_PRIMARY to your Alchemy or QuickNode WebSocket URL
docker compose -f deploy/docker-compose.yml up -d
```

Default ports:
- `http://localhost:3000` — frontend
- `http://localhost:8080` — API
- `ws://localhost:8080/v1/stream` — WebSocket

The indexer will cold-start by backfilling recent blocks; first useful data usually arrives within a few minutes. Production deployments should backfill from contract genesis or a meaningful start block — configure `BACKFILL_START_BLOCK` in `.env`.

For full deployment instructions including managed Postgres/Redis options, see [`deploy/README.md`](./deploy/README.md).

---

## Quick start (use the SDK)

If you just want chain data and don't need to self-host, point at the reference instance:

```sh
npm install @axon/sdk
```

```ts
import { Axon } from '@axon/sdk';

const axon = new Axon({ chainId: 1 });

axon.events.subscribe(
  { contractAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', eventName: 'Transfer' },
  (event) => console.log(event.params)
);
```

Full SDK documentation: [`sdk/README.md`](./sdk/README.md).

---

## Develop locally

Per-package setup. Each subdirectory has its own README with development instructions.

**Prerequisites:**
- Rust 1.75+ (for the indexer)
- Node 18+ and pnpm (for everything else)
- Docker (for local Postgres + Redis)

**Bring up the infra:**

```sh
docker compose -f deploy/docker-compose.dev.yml up -d postgres redis
```

**Run the indexer:**

```sh
cd indexer
cargo run
```

**Run the API:**

```sh
cd api
pnpm install
pnpm dev
```

**Run the web app:**

```sh
cd web
pnpm install
pnpm dev
```

**Run the SDK tests:**

```sh
cd sdk
pnpm install
pnpm test
```

---

## Architecture at a glance

```
[Ethereum] → [RPC] → [Indexer (Rust)] → [Postgres + Timescale]
                          ↓
                      [Redis pub/sub]
                          ↓
                     [API (TypeScript)] → REST + WebSocket
                          ↓
                  [Web app]  [@axon/sdk]
```

The indexer is the only writer to Postgres. The API is read-only. All decoded events flow through a single in-process ingestion bus on the indexer side, which makes v2 features (mempool, replay) additive rather than requiring restructuring.

**Full architecture documentation:** [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md)
**Interactive diagram:** [axon-explorer.poldo.pro/architecture](https://axon-explorer.poldo.pro/architecture)

---

## v1 / v2

**v1 (current scope):**
- Rust indexer with reorg handling, ABI-based event decoding, 4byte.directory fallback
- REST + WebSocket API
- `@axon/sdk` published to npm
- Next.js explorer frontend + user portal
- Single chain deployment (Ethereum mainnet at the reference instance; configurable for any EVM chain)

**v2 (designed, not built):**
- Mempool ingestion (feature-flagged per chain)
- Replay state from block N (archive-RPC-backed, with caching and protocol-aware decoding)

The v1 architecture has explicit hooks for v2 features — schema fields, ingestion sources, SDK types — so v2 can be added without rewrites. See [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) §8.

---

## Configuration

The whole stack is configured via environment variables. See [`deploy/env.example`](./deploy/env.example) for the full list. Key variables:

| Variable | Purpose |
|---|---|
| `CHAIN_ID` | Which EVM chain to index (default: 1) |
| `RPC_PRIMARY` | Primary RPC endpoint (WebSocket required for live streaming) |
| `RPC_FALLBACK` | Fallback RPC, used when primary degrades |
| `DATABASE_URL` | Postgres connection string |
| `REDIS_URL` | Redis connection string |
| `AUTH_MODE` | `none` / `api_keys` / `custom` |
| `BACKFILL_START_BLOCK` | First block to backfill from (default: head − 100k) |
| `API_PORT` | Where the API listens (default: 8080) |

---

## Self-hosting notes

Axon Explorer is designed to run on a single small VPS. The reference instance at `axon-explorer.poldo.pro` runs on modest infrastructure — this is intentional. If your deployment needs to scale beyond that, both the indexer and the API can run as multiple instances; the indexer should be sharded by block range or chain, the API is stateless and can be horizontally scaled behind a load balancer (with sticky sessions for WebSocket clients).

A note on RPC costs: the indexer's free-tier RPC usage is modest, but live mainnet ingestion can push you into paid tiers depending on your provider. Budget accordingly.

---

## Contributing

Contributions welcome. The project is small enough that there's no formal contribution process; open an issue or a PR and we'll talk.

**A few principles the codebase follows:**
- The indexer is the only writer to Postgres. API code that writes to the database will be rejected.
- The SDK and the API are versioned together. Breaking changes to the API mean a major SDK release.
- v2 hooks live in v1 code as typed `NotImplementedError` paths. Don't strip them.
- Tests in the indexer use a real Postgres instance via Docker; no mocks for the database layer.

**Code style:**
- Rust: `cargo fmt` + `cargo clippy`, both must pass
- TypeScript: Biome (config in repo root)

---

## License

MIT. Use it, fork it, deploy your own.

---

## Project context

Built by [Leo](https://poldo.pro) as a portfolio piece and an open-source contribution to the EVM tooling space. The /about page on the live instance has the longer story.

If you're a hiring manager or a recruiter who landed here from poldo.pro: thanks for reading this far. The architecture diagram and the SDK README are probably the most useful artifacts for evaluating the work.
