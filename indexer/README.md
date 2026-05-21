# `indexer/` — Axon Explorer indexer

Rust binary that ingests blocks and logs from an EVM RPC, decodes them, and
writes to Postgres + Redis. See `docs/ARCHITECTURE.md` §2 for the task layout.

## Quick start

```bash
# 1. start local infra
docker compose -f ../deploy/docker-compose.dev.yml up -d postgres redis

# 2. set env (or copy the example)
cp ../deploy/env.example ../.env
# edit ../.env: set RPC_PRIMARY to a real wss:// endpoint

# 3. run
cargo run
```

On first run the indexer:

1. Loads config from `../.env` (via `dotenvy`).
2. Connects to Postgres.
3. **Verifies the TimescaleDB extension is installed.** Exits with code 1 if
   not — the dev `docker-compose.dev.yml` uses the `timescale/timescaledb`
   image so this passes out of the box.
4. Runs the migrations in `./migrations/`.
5. Reconciles the Timescale retention policies against `RETENTION_DAYS`.

## Database tooling — sqlx-cli

The indexer uses `sqlx` with compile-time-checked queries. For local
development you'll want the `sqlx-cli` tool (not checked into the repo — it's
a user tool):

```bash
cargo install sqlx-cli --no-default-features --features postgres,rustls
```

### Online vs offline build modes

`sqlx::query!` macros need to verify queries against a real schema at compile
time. There are two ways to satisfy that:

- **Online** (local dev): set `DATABASE_URL` so `cargo check` / `cargo build`
  can connect to Postgres directly. The dev `docker-compose.dev.yml` exposes
  Postgres on `localhost:5432`, so this works:

  ```bash
  DATABASE_URL=postgres://axon:axon@localhost:5432/axon cargo check
  ```

- **Offline** (CI, Docker builds): run `cargo sqlx prepare` once against a live
  DB to write a `.sqlx/` query cache, then compile with `SQLX_OFFLINE=true`
  (no DB needed). The cache is git-ignored for v1 — regenerate before publishing
  offline-mode builds:

  ```bash
  DATABASE_URL=postgres://axon:axon@localhost:5432/axon cargo sqlx prepare
  SQLX_OFFLINE=true cargo build  # uses .sqlx/, no DB required
  ```

## Integration tests

`tests/db_writer_test.rs` exercises the db_writer against the live dev Postgres.
The tests are marked `#[ignore]` so `cargo test` stays fast — run them
explicitly when needed:

```bash
DATABASE_URL=postgres://axon:axon@localhost:5432/axon \
  cargo test --test db_writer_test -- --ignored --nocapture
```

Each test uses a synthetic chain_id (100_001+) so it doesn't collide with
mainnet rows or with the other parallel tests.

## Migrations

Migrations live in `./migrations/` and are applied at startup via
`sqlx::migrate!`. The naming convention is `NNNN_description.sql` (zero-padded
sequence, snake_case description). One transactional file per logical change.

Retention policies are created in the initial migration with a default of
3 days. The indexer reconciles them against the `RETENTION_DAYS` env var on
every startup — there is no manual step to change retention, just update the
env var and restart.
