# Axon Explorer — Monorepo Structure

> This document captures the monorepo structural decisions. It is referenced by the scaffolding prompt and by any future tooling that operates on the repo layout.

---

## Top-level layout

```
axon-explorer/
├── README.md                      # Monorepo landing page (already drafted)
├── AGENTS.md                      # Operating instructions for AI agents (canonical)
├── CLAUDE.md                      # One-line pointer to AGENTS.md
├── LICENSE                        # MIT
├── .gitignore
├── .editorconfig
├── package.json                   # pnpm workspace root
├── pnpm-workspace.yaml            # declares the TS workspaces
├── biome.json                     # Biome config for TS formatting/linting
├── Cargo.toml                     # Cargo workspace root (members: indexer)
│
├── indexer/                       # Rust: chain → Postgres + Redis
│   ├── Cargo.toml
│   └── src/
│
├── api/                           # TypeScript (Hono): REST + WebSocket
│   ├── package.json
│   ├── tsconfig.json
│   └── src/
│
├── sdk/                           # TypeScript: @axon/sdk on npm
│   ├── package.json
│   ├── tsconfig.json
│   ├── README.md                  # (the SDK_README.md we drafted, moved here)
│   └── src/
│
├── web/                           # Next.js 14: explorer UI + user portal
│   ├── package.json
│   ├── tsconfig.json
│   ├── next.config.ts
│   └── app/
│
├── deploy/                        # Self-hosting and deployment
│   ├── README.md                  # Deployment instructions
│   ├── docker-compose.yml         # Full stack
│   ├── docker-compose.dev.yml     # Postgres + Redis only, for local dev
│   ├── env.example                # All env vars with comments
│   ├── indexer.Dockerfile
│   ├── api.Dockerfile
│   └── web.Dockerfile
│
└── docs/                          # Project documentation
    ├── SPECS.md                   # (already drafted)
    ├── ARCHITECTURE.md            # (already drafted)
    ├── ABOUT.md                   # Content for /about page (already drafted)
    ├── architecture.json          # (already drafted)
    ├── architecture.html          # (already drafted)
    └── roadmap.html               # (already drafted)
```

The user has already placed the drafted documents in `axon-explorer/`. The scaffold will move them into their final positions (`docs/`, `sdk/README.md`).

---

## Why monorepo, not polyrepo

Four pieces (indexer, api, sdk, web) ship together and version together. The SDK consumes the API; the web app consumes the SDK. One PR atomically updates all consumers when the contract changes. One person maintains everything — polyrepo coordination overhead isn't justified.

The "self-hosters only want the indexer" objection is moot: self-hosting means running the full stack.

---

## Why flat-by-service, not `apps/` + `packages/`

Only four top-level units, only one truly shared library (the SDK). Adding an `apps/` and `packages/` hierarchy on top of this is bureaucracy. Flat is honest and matches what people see in explorer codebases like Otterscan and Blockscout.

---

## Workspace configuration

### pnpm workspaces (TypeScript)

`pnpm-workspace.yaml`:
```yaml
packages:
  - 'api'
  - 'sdk'
  - 'web'
```

The web app depends on `@axon/sdk`. The SDK re-exports inferred types from `axon-explorer-api/types`, which is the entry point for the inferred TypeScript types coming out of the API's Zod schemas. The API's schemas are the single source of truth — change a schema, the SDK type follows automatically, no drift possible.

**Dependency direction (strict):**
- `api` depends on nothing internal (its Zod schemas are the source of truth)
- `sdk` depends on `axon-explorer-api` (for inferred types via the `axon-explorer-api/types` entry)
- `web` depends on `@axon/sdk` (for everything the frontend queries)
- No circular dependencies

### Cargo workspace (Rust)

Root `Cargo.toml`:
```toml
[workspace]
members = ["indexer"]
resolver = "2"
```

v1 has one crate. If the indexer grows complex enough to warrant splitting (e.g., a separate `indexer-core` library), it can become multi-crate without restructuring the workspace.

---

## Tooling decisions

| Concern | Choice | Reason |
|---|---|---|
| Package manager (TS) | **pnpm** | Workspace support, fast, disk-efficient |
| Build tool (TS) | **tsup** (sdk), **Next.js** (web), **tsx** (api dev) | Right tool per use case; no Turborepo for v1 |
| Linter/formatter (TS) | **Biome** | Single tool, fast, replaces eslint + prettier |
| Linter/formatter (Rust) | **rustfmt + clippy** | Standard |
| Node version | **20 LTS** | Pinned via `.nvmrc` and `engines` |
| Rust version | **1.75+** | Pinned via `rust-toolchain.toml` |
| Test runners | **vitest** (TS), **cargo test** (Rust) | Standard |
| Versioning | **changesets** | Independent SDK versioning, automated changelogs |

**Explicitly not using for v1:**
- **Turborepo / Nx** — adds complexity for a 4-package monorepo. `pnpm -r run build` covers the cases we need.
- **A shared `types/` package** — premature abstraction. The SDK owns public types; the API imports from `@axon/sdk` as a workspace dep.
- **TypeScript path aliases across packages** — workspace dependencies already do this; aliases add a layer of indirection that complicates IDE tooling.

---

## Environment variables

Single `.env` file at the repo root, sourced by all services. Validated at startup in each service (Zod for TS, custom parser for Rust).

See `deploy/env.example` for the canonical list. Highlights:

| Variable | Used by | Purpose |
|---|---|---|
| `CHAIN_ID` | indexer, api | Which EVM chain this instance indexes |
| `RPC_PRIMARY` | indexer | WebSocket RPC URL (required) |
| `RPC_FALLBACK` | indexer | Fallback RPC URL (optional, recommended) |
| `DATABASE_URL` | indexer, api | Postgres connection string |
| `REDIS_URL` | indexer, api | Redis connection string |
| `AUTH_MODE` | api | `none` / `api_keys` / `custom` |
| `API_PORT` | api | API listen port (default: 8080) |
| `WEB_PORT` | web | Frontend port (default: 3000) |
| `BACKFILL_START_BLOCK` | indexer | First block to backfill from |
| `LOG_LEVEL` | indexer, api | `trace` / `debug` / `info` / `warn` / `error` |

---

## Deployment topology (reference instance)

The reference instance at `axon-explorer.poldo.pro` runs on:

- A single small VPS for the indexer + API (one Docker Compose stack)
- Managed Postgres (Neon or Railway), Timescale extension enabled
- Managed Redis (Upstash)
- The Next.js frontend deployed to Vercel, pointing at the API hostname

Self-hosters can run all four pieces (indexer, api, postgres, redis) on a single VPS via `docker-compose.yml`, or split them as needed. The Docker Compose file in `deploy/` is the canonical self-host recipe.

---

## What "scaffold complete" means

The scaffold is done when:

1. All directories exist with appropriate stub files
2. `pnpm install` at the root succeeds and links workspaces
3. `cargo check` in the root succeeds for the indexer
4. `pnpm -r build` builds all TS packages (sdk, api, web) — stubs are fine, just no compile errors
5. `docker compose -f deploy/docker-compose.dev.yml up postgres redis` brings up the dev infra
6. All previously drafted docs are in `docs/` (and SDK_README.md is at `sdk/README.md`)
7. Initial git commit ready to push

No functional code yet — just a working skeleton.
