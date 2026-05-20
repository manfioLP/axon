# Deployment

Recipes for running Axon Explorer locally, in production, and against managed services.

## Local development

Bring up Postgres + Redis for local development against `cargo run`/`pnpm dev`:

```sh
cp deploy/env.example .env
docker compose -f deploy/docker-compose.dev.yml up -d
```

Then run the indexer, API, and web app from the workspace:

```sh
cargo run -p axon-explorer-indexer
pnpm --filter axon-explorer-api dev
pnpm --filter axon-explorer-web dev
```

## Production deployment (self-hosted, single VPS)

The reference recipe: run the full stack with Docker Compose on a single small VPS.

```sh
cp deploy/env.example .env
# edit .env: set CHAIN_ID, RPC_PRIMARY, AUTH_MODE, secrets
docker compose -f deploy/docker-compose.yml up -d
```

The Compose file builds the indexer, API, and web app from the source tree and wires them to Postgres (with the Timescale extension) and Redis. Postgres and Redis volumes persist under `./data/`.

## Managed services (reference instance)

The hosted instance at `axon-explorer.poldo.pro` runs:

- **Indexer + API** on a single small VPS via Docker Compose
- **Postgres + Timescale** as a managed database (Neon or Railway)
- **Redis** as a managed service (Upstash)
- **Web** on Vercel, pointing at the API hostname

See `docs/MONOREPO.md` §"Deployment topology" for details.

## Environment variables

See `deploy/env.example` for the canonical list of variables with comments.
