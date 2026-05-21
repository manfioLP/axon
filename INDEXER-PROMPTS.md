# Indexer build sequence — Prompts 1 through 4

> Run these in order. **Verify each prompt's output works before pasting the next.** Each prompt is self-contained and tells Claude Code what to do; you don't need to add context.
>
> Estimated agent time: 3-4 hours total. Each section says how to verify before moving on.

---

## How to use this document

1. Open Claude Code in your `axon-explorer/` directory
2. Copy the contents of one PROMPT block at a time
3. Paste, let it work, verify with the commands listed
4. If verification passes, paste the next prompt
5. If verification fails, debug or ask Claude Code to fix specific issues before continuing

**Do not paste all four prompts at once.** They depend on each other; running them sequentially gives Claude Code clean context for each piece.

---

# Prompt 1 — Schema, migrations, doc updates

**Goal:** Postgres schema in place, migrations that run cleanly, docs reflect our latest decisions.
**Estimated time:** 30-45 minutes of agent work.

### --- PROMPT 1 START ---

Read `AGENTS.md` first if you haven't this session. Two pieces of work in order.

## Part A: Documentation updates

Several decisions were made since the scaffold. Update these files with targeted edits — do not rewrite them wholesale.

**Decisions to incorporate:**

1. **TimescaleDB is required.** The indexer will not start if the extension is missing. On startup, run `SELECT extversion FROM pg_extension WHERE extname = 'timescaledb';`. If empty, log an error pointing at the docker-compose default (which uses the `timescale/timescaledb` image) and exit with code 1.

2. **Bounded retention via `RETENTION_DAYS` env var.** Default: `3` (small VPS-friendly). The schema creates Timescale retention policies on `events`, `transactions`, `blocks` tables using this value. Set `RETENTION_DAYS=0` to disable retention (unbounded growth — self-hoster's choice).

3. **Backfill cold-start.** On first run, the indexer backfills the last `RETENTION_DAYS × 7200` blocks from chain head (Ethereum produces ~7200 blocks/day). If `RETENTION_DAYS=0`, fall back to backfilling the last 100,000 blocks (~14 days) so the indexer doesn't try to backfill from genesis.

4. **Cost model and deployment target.** The reference instance runs on a single Hetzner CX22 VPS (€4.59/mo, 40 GB disk, 2 vCPU, 4 GB RAM). With `RETENTION_DAYS=3` and Timescale compression, steady-state disk usage is ~5 GB. This is intentional — the project is designed to stay at $5/mo forever.

5. **No backups in v1.** The reference instance does not back up the database. Reasoning: the indexer is the source of truth's mirror, not the source of truth itself; if the database is lost, re-indexing from chain history restores everything within hours. Backups add operational complexity (storage costs, encryption keys, restore drills) that isn't justified for a demo. Self-hosters who need backups can add their own `pg_dump` cron job. Document this clearly so reviewers see the trade-off was deliberate.

**Files to update:**

- `docs/SPECS.md` — Add the retention and cost decisions to §2.3 (supporting features) and §6 (Deployment, openness, and auth). Add a brief note about no-backups-by-design.
- `docs/ARCHITECTURE.md` — Update §3 (data layer) to mention retention policies and the Timescale-required check. Update §7 (deployment) with the Hetzner CX22 specifics and the 3-day retention default.
- `deploy/env.example` — Add `RETENTION_DAYS=3` with a comment explaining the trade-offs.

Do **not** invent new sections. Edit existing ones. Keep changes surgical.

## Part B: Schema and migrations

Set up sqlx-cli and write the initial migration that creates the full schema described in `docs/ARCHITECTURE.md` §3.

**Steps:**

1. **Add sqlx-cli to the project.** Add a note in `indexer/README.md` (create if missing) about installing sqlx-cli (`cargo install sqlx-cli --no-default-features --features postgres,rustls`). Do not check sqlx-cli itself into the repo — it's a user tool.

2. **Create `indexer/migrations/` directory.** This is where sqlx looks by default.

3. **Write the initial migration: `migrations/0001_initial_schema.sql`.** Single transactional migration that:
   - Enables the TimescaleDB extension: `CREATE EXTENSION IF NOT EXISTS timescaledb;`
   - Creates the `event_status` enum: `'pending', 'confirmed', 'dropped', 'finalized'`
   - Creates the `blocks` table (block_number, hash, parent_hash, timestamp, miner, gas_used, gas_limit, transaction_count). Primary key `(chain_id, block_number)`. Unique constraint on `(chain_id, hash)`.
   - Creates the `transactions` table with full tx fields (hash, block_number, block_timestamp, index, from, to, value, gas, gas_price, gas_used, status, nonce, input). Primary key `(chain_id, hash)`.
   - Creates the `events` table per `ARCHITECTURE.md` §3.2 exactly as specified there, including the `status` enum and `decode_confidence` column.
   - Creates the `contracts` table per `ARCHITECTURE.md` §3.3 including the `storage_layout` column (used by v2, stored from v1).
   - Creates the `addresses` table (chain_id, address, label, ens_name, classification, created_at).
   - Converts `events`, `transactions`, `blocks` to hypertables via `create_hypertable(..., 'block_timestamp' or 'timestamp', if_not_exists => TRUE)`.
   - Creates the indexes specified in `ARCHITECTURE.md` §3.2 (`events_by_contract`, `events_by_address`, `events_by_signature`).
   - Adds Timescale retention policies on the three hypertables using `add_retention_policy('events', INTERVAL '${RETENTION_DAYS} days')` — but wait: SQL files are static. Migration files cannot read env vars at apply time. **Therefore:** the migration creates retention policies with a sensible default (say, `INTERVAL '3 days'`), and the indexer's startup code reconciles the policy against the env var: if `RETENTION_DAYS` differs from the current policy, the indexer calls `remove_retention_policy` and `add_retention_policy` with the new value. Document this in the migration as a comment.

4. **Write the env-var validation in `indexer/src/env.rs`** (create the file). Use whatever pattern you prefer — a manual parser is fine; we're not adding `figment` or `config` crates. Expose a single `Config` struct with: `chain_id: u64`, `rpc_primary: String`, `rpc_fallback: Option<String>`, `database_url: String`, `redis_url: String`, `retention_days: u32`, `backfill_start_block: Option<u64>`, `log_level: String`. Load via `dotenvy` then validate. Return a clear error if anything required is missing.

5. **Update `indexer/src/main.rs`** to:
   - Load env via `env::Config::from_env()?`
   - Initialize tracing with the configured log level
   - Connect to Postgres via sqlx
   - Run the Timescale extension check (`SELECT extversion FROM pg_extension WHERE extname = 'timescaledb'`). If empty, log the clear error described above and exit with code 1.
   - Run migrations via `sqlx::migrate!("./migrations").run(&pool).await?`
   - Reconcile the retention policy against `RETENTION_DAYS` (the env var) — if it differs from what's set, update it.
   - Log a "ready" message with config summary (chain_id, retention_days, etc.)
   - Then exit cleanly (no real ingestion yet — that's Prompt 2)

6. **Set up the sqlx query cache.** Add `.sqlx/` to `.gitignore` if not already there. Document in `indexer/README.md` how to run `cargo sqlx prepare` for offline builds (relevant when we add compile-time-checked queries later).

7. **Add sqlx and any other needed dependencies** to `indexer/Cargo.toml`. sqlx should have features `["runtime-tokio-rustls", "postgres", "macros", "migrate", "uuid", "chrono", "json"]`. Also add `dotenvy` if not already present.

### Verification before moving on

After Claude Code reports done, run these:

```bash
cd indexer
cargo check                                                                   # compiles cleanly
docker compose -f ../deploy/docker-compose.dev.yml up -d postgres redis       # start local infra
cp ../deploy/env.example ../.env                                              # create env file
# edit .env: set DATABASE_URL, REDIS_URL to point at the docker services
cargo run                                                                     # should run migrations and exit
docker compose -f ../deploy/docker-compose.dev.yml exec postgres \
  psql -U axon -d axon -c "\dt"                                               # should list events, transactions, blocks, contracts, addresses
docker compose -f ../deploy/docker-compose.dev.yml exec postgres \
  psql -U axon -d axon -c "SELECT * FROM timescaledb_information.hypertables;"  # should show 3 hypertables
```

If those all pass, you're ready for Prompt 2. If anything fails, ask Claude Code to fix the specific issue before continuing.

### --- PROMPT 1 END ---

---

# Prompt 2 — Block follower with reorg detection

**Goal:** Indexer connects to mainnet, follows new heads, fetches logs, prints what it sees. No decoding yet, no DB writes yet — just proving the pipeline plumbing works.

**Estimated time:** 60-90 minutes of agent work.

### --- PROMPT 2 START ---

Read `AGENTS.md` if context was lost. The migrations from Prompt 1 should be in place and tested.

This prompt implements the **block follower** task and the **ingestion bus** scaffolding. No event decoding yet; no DB writes yet. The goal is end-to-end plumbing: chain → indexer process → stdout, with reorg detection.

## What to build

### 1. `indexer/src/ingestion_bus.rs`

The in-process bus described in `ARCHITECTURE.md` §2.1. Concretely:

- Define a `RawBlockBatch` struct: `{ chain_id, block_number, block_hash, parent_hash, block_timestamp, logs: Vec<alloy::rpc::types::Log>, is_reorg_replacement: bool }`
- Define a `RewindEvent` struct: `{ chain_id, from_block: u64, to_block: u64 }`
- Define an enum `IngestionMessage { Batch(RawBlockBatch), Rewind(RewindEvent) }`
- Create a `Bus` struct that owns a bounded `tokio::sync::mpsc::Sender<IngestionMessage>` and exposes a `send(msg)` method
- Expose a `BusReceiver` wrapper around the matching `Receiver` for consumers

This is intentionally minimal — just enough to plug sources and sinks together. Future prompts will add a DB-writer consumer and a fan-out consumer.

### 2. `indexer/src/block_follower.rs`

Subscribes to new heads on the primary RPC and dispatches them through the bus. Concretely:

- Take an `alloy::providers::Provider` (websocket transport), a `Bus`, and a `Config` reference.
- Maintain in-memory state: `tail_block: Option<u64>` and a small ring buffer of the last 32 `(block_number, block_hash)` pairs for reorg detection.
- Subscribe to `newHeads` via `provider.subscribe_blocks()`.
- For each new head:
  - Fetch the full block (with transactions) and its receipts/logs (`eth_getLogs` filtered by block hash for safety).
  - Reorg check: if the new block's `parent_hash` doesn't match the last block's `hash` in the ring buffer, walk back the buffer until we find the common ancestor. Emit a `Rewind { from_block: old_tail, to_block: common_ancestor }` message on the bus. Then trim the ring buffer to the common ancestor.
  - Append the new block to the ring buffer (evict the oldest if buffer is full).
  - Emit a `Batch` message on the bus.
- Log at `info` level: every new head with block number, log count, and (if reorg) the rewind range.
- On RPC error: log at `warn`, sleep briefly with exponential backoff (1s → 30s capped), retry. If the primary fails repeatedly and `rpc_fallback` is configured, switch to the fallback. Don't get fancy with the failover — a simple swap of the provider is fine.

### 3. A temporary "log consumer" for visibility

While the DB writer and fanout publisher don't exist yet, hook up a temporary consumer in `main.rs` that pulls from the bus and logs what it sees. Concretely:

- Spawn a tokio task that owns the `BusReceiver`.
- For each `Batch`, log: `block N (hash 0xab..cd, parent 0x..., timestamp T, X logs)`
- For each `Rewind`, log: `REORG: rewinding blocks (from_block..=to_block]`

This is throwaway code — it'll be replaced by the real consumers in Prompts 3 and 4. Mark it clearly with a `// TEMP: replaced by db_writer + fanout_publisher in subsequent work`.

### 4. Wire it all up in `main.rs`

The startup sequence becomes:

1. Load config (already done in Prompt 1)
2. Init tracing
3. Connect to Postgres, run Timescale check, run migrations, reconcile retention (already done)
4. Connect to the RPC (alloy provider with WebSocket transport, fallback if configured)
5. Create the `Bus` and `BusReceiver`
6. Spawn the temporary log-consumer task
7. Spawn the `block_follower` task with the provider, bus, and config
8. Wait for shutdown (Ctrl+C or SIGTERM) using `tokio::signal::ctrl_c()`
9. On shutdown: log "shutting down gracefully", drop the bus sender (which closes the receiver and stops the consumer), abort the block_follower task, exit cleanly

### Notes

- Use `alloy = "0.5"` features as needed (`pubsub`, `provider-ws`, `rpc-types-eth`). Add features to `Cargo.toml` if not already enabled.
- The RPC URL in env must be a WebSocket URL for `subscribe_blocks` to work. If the user provided an HTTP URL, log a clear error: "RPC_PRIMARY must be a ws:// or wss:// URL for live streaming."
- Reorg detection should handle the common cases (1-2 block reorgs) cleanly. Deep reorgs (32+ blocks) are exceedingly rare on mainnet; if the ring buffer doesn't contain a common ancestor, log an error and reset state (don't crash).
- No DB writes yet. All output is via `tracing` logs.
- No tests required yet — we'll add integration tests after the db_writer lands in Prompt 4.

### Verification

```bash
cd indexer
cargo check                                  # compiles
# Set RPC_PRIMARY in .env to a real Ethereum mainnet WS endpoint (Alchemy free tier)
cargo run                                    # should start, connect, begin logging new heads
```

You should see output like:
```
INFO axon_indexer: starting indexer chain_id=1 retention_days=3
INFO axon_indexer: connected to RPC primary
INFO axon_indexer: new head block_number=21342567 hash=0x... timestamp=... logs=185
INFO axon_indexer: new head block_number=21342568 hash=0x... timestamp=... logs=142
...
```

Roughly one log line every 12 seconds (Ethereum block time). If you see this for ~3 blocks in a row, the block follower is working. Ctrl+C should shut down cleanly.

If you see no output after 30 seconds, the WebSocket connection or subscription is broken — debug with Claude Code.

### --- PROMPT 2 END ---

---

# Prompt 3 — Event decoder

**Goal:** Decode raw logs into typed events with named parameters. ABI-based for verified contracts, 4byte fallback for unknown.

**Estimated time:** 45-60 minutes of agent work.

### --- PROMPT 3 START ---

Read `AGENTS.md` if context was lost. The block follower from Prompt 2 should be running and emitting `Batch` messages on the bus.

This prompt implements the **event decoder** that sits between the block follower and the (still-future) DB writer. It transforms raw `alloy::rpc::types::Log` into typed `DecodedEvent`s with named parameters.

## What to build

### 1. The `DecodedEvent` type

In `indexer/src/event_decoder.rs` (or a new `indexer/src/types.rs` if you prefer):

```rust
pub struct DecodedEvent {
    pub chain_id: u32,
    pub block_number: u64,
    pub block_timestamp: chrono::DateTime<chrono::Utc>,
    pub transaction_hash: [u8; 32],
    pub transaction_index: u32,
    pub log_index: u32,
    pub contract_address: [u8; 20],
    pub event_signature: Option<[u8; 32]>,    // topic-0 hash
    pub event_name: Option<String>,            // decoded name, None if undecoded
    pub decoded_params: Option<serde_json::Value>,
    pub raw_topics: Vec<[u8; 32]>,
    pub raw_data: Vec<u8>,
    pub status: EventStatus,                   // always Confirmed for now
    pub decode_confidence: u8,                 // 100 ABI match, 50 4byte, 0 undecoded
}
```

`EventStatus` is an enum matching the SQL enum from the schema.

### 2. The decoder

A `Decoder` struct that owns:
- A `PgPool` (for looking up ABIs by contract address)
- An in-memory cache of `(contract_address) → Option<Abi>` to avoid repeated DB hits. Use a simple `dashmap::DashMap` or `tokio::sync::RwLock<HashMap<...>>`.
- An in-memory cache of `(topic_0) → Option<EventSignature>` for the 4byte fallback path.

Public method: `async fn decode(&self, log: &Log, block_timestamp: ...) -> DecodedEvent`.

The decode logic:

1. **ABI path:** look up the contract's ABI in Postgres (or the cache). If found, find the event matching `topic_0` in the ABI, decode params using alloy's ABI decoding. Set `event_name` to the ABI's event name, `decoded_params` to a JSON object of name→value, `decode_confidence = 100`.

2. **4byte fallback path:** if no ABI is found, look up `topic_0` against the 4byte cache. If not cached, fetch from `https://www.4byte.directory/api/v1/event-signatures/?hex_signature=0x{hex}` and cache the result. If a match is found, parse the signature string (e.g., `Transfer(address,address,uint256)`) into types, attempt to decode `raw_data` against those types. Set `event_name` to the signature name, `decoded_params` to a best-effort JSON object, `decode_confidence = 50`.

3. **Undecoded path:** if neither path succeeds, return a `DecodedEvent` with `event_name = None`, `decoded_params = None`, `decode_confidence = 0`. Raw fields still populated.

### 3. Wire it into the pipeline

The block follower currently emits `RawBlockBatch` containing `Vec<Log>`. The decoder sits between the block follower and the bus, OR it can be a downstream consumer of `RawBlockBatch` that re-emits `DecodedBlockBatch`.

I'd suggest the latter: make the decoder its own task that consumes from a "raw" bus and produces to a "decoded" bus. This keeps the block follower simple (it doesn't need to know about decoding) and makes the decoder testable in isolation.

Concretely:
- Rename the existing `Bus` to `RawBus`, carrying `RawBlockBatch` and `Rewind`.
- Add a new `DecodedBus`, carrying `DecodedBlockBatch { chain_id, block_number, block_hash, block_timestamp, events: Vec<DecodedEvent> }` and `Rewind`.
- The decoder task consumes from `RawBus`, decodes all logs in a batch, emits a `DecodedBlockBatch` on `DecodedBus`. Rewind messages pass through unchanged.
- The temporary log consumer now consumes from `DecodedBus`. Update its log lines to show `event_name` for decoded events, "(undecoded)" for confidence=0.

### 4. Add a few seed ABIs for verification

So the demo isn't completely "(undecoded)" out of the gate, add a one-shot helper that inserts a small set of well-known ABIs into the `contracts` table on first startup *if the table is empty*. This is a `seed_well_known_contracts()` function called from `main.rs` after migrations. **Important:** this only runs if the contracts table is empty — it's a convenience for the first run, not a permanent fixture.

Seed at minimum:
- USDC: `0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48`
- WETH: `0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2`
- Uniswap V2 Router: `0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D`
- Uniswap V3 Router: `0xE592427A0AEce92De3Edee1F18E0157C05861564`

These ABIs are publicly available; Claude Code can fetch them from etherscan-style sources, or just include the relevant event signatures (Transfer, Approval, Swap, etc.) as a hard-coded minimal ABI for v1.

This contradicts the earlier "no seed contracts" decision — but only minimally and for a clear reason: the demo needs to show decoded events from block one, not "(undecoded) (undecoded) (undecoded)" until someone manually verifies a contract. **Note this in `SCAFFOLD_NOTES.md`** as a deliberate change from the original spec.

### 5. Cargo.toml additions

- `reqwest` (for 4byte lookups, with `json` feature, `rustls-tls`)
- `dashmap` (for the caches, or use Mutex/RwLock if you prefer no extra dep)
- `chrono` should already be there from Prompt 1 via sqlx

### Verification

```bash
cargo check
cargo run
```

You should see decoded log lines like:
```
INFO axon_indexer: new head block_number=21342567 events=185 (Transfer:142, Approval:38, Swap:5)
INFO axon_indexer: undecoded events from contracts: 0xab..cd (3), 0xef..89 (1)
```

If you see decoded event names for USDC/WETH transfers, the decoder is working.

### --- PROMPT 3 END ---

---

# Prompt 4 — DB writer + first end-to-end pipeline

**Goal:** Decoded events land in Postgres. The pipeline runs end-to-end: chain → block follower → decoder → db writer → Postgres.

**Estimated time:** 45-60 minutes of agent work.

### --- PROMPT 4 START ---

Read `AGENTS.md` if context was lost. Prompts 1-3 should be working: events flow through the pipeline and are logged to stdout. This prompt replaces the temporary log consumer with a real DB writer.

## What to build

### 1. `indexer/src/db_writer.rs`

A task that consumes from the `DecodedBus` and writes to Postgres in batches.

**Behavior:**
- Maintain an internal buffer of `DecodedEvent` (also `Block` and `Transaction` rows when those are added later — for v1 of this prompt, just events).
- Flush conditions: every 500 events buffered, OR every 2 seconds (whichever comes first).
- On flush: single batched `INSERT ... ON CONFLICT DO NOTHING` against the events table, using sqlx's bulk insert pattern (UNNEST arrays or COPY).
- On Rewind: delete events where `(chain_id, block_number) BETWEEN to_block+1 AND from_block`. This must happen before processing any further batches in case the same block re-arrives.
- Idempotent on the natural key `(chain_id, block_number, transaction_index, log_index)` — duplicates from re-fetches or replays are silently ignored.
- Log at `info` level: every flush with event count and latency.
- On Postgres error: log at `error`, retry up to 3 times with backoff, then panic (the indexer's safety story prefers crash-and-restart to silent data loss).

### 2. Block + transaction storage

For each `DecodedBlockBatch` received, also write:
- One row into `blocks` (block_number, block_hash, parent_hash, timestamp, etc.) — most of this needs to be extracted from the alloy `Block` type in the block follower and passed through the bus. **You'll need to expand `RawBlockBatch`/`DecodedBlockBatch` to carry block metadata, not just logs.**
- One row per transaction into `transactions`.

If this expansion is non-trivial, it's fine to defer transaction storage to a follow-up prompt and only persist blocks + events for now. Note the deferral in `SCAFFOLD_NOTES.md`.

### 3. Update main.rs

Replace the temporary log-consumer task with the real `db_writer` task. The log-consumer code can be deleted entirely (it served its purpose during Prompts 2-3).

Add a startup log line that confirms the writer is connected and ready to insert.

### 4. Add compile-time-checked queries

Now that we have a real database to point at, switch the queries in `db_writer.rs` to use `sqlx::query!` (the compile-time-checked macro) rather than runtime strings. This requires that `DATABASE_URL` is set during `cargo check` (or that you've run `cargo sqlx prepare` to generate the offline cache).

Add to `indexer/README.md`: a section explaining the two modes (online: needs DATABASE_URL; offline: needs `.sqlx/` cache). Add a `cargo sqlx prepare` step to a Makefile or justfile if you want to make it discoverable.

### 5. Integration test

Add `indexer/tests/db_writer_test.rs` that:
- Spins up a real Postgres via `sqlx::testcontainers` (or sets up a test DB via docker-compose.dev.yml — your call)
- Inserts a handful of synthetic `DecodedEvent`s via the db_writer
- Queries them back, verifies they're present and correctly shaped
- Tests the rewind path: insert events for blocks 100-110, send a Rewind for blocks 105-110, verify only 100-104 remain

Mark slower integration tests with `#[ignore]` if needed so `cargo test` stays fast for the common case.

### Verification

```bash
cargo check
cargo test
cargo run
# In another terminal:
docker compose -f deploy/docker-compose.dev.yml exec postgres \
  psql -U axon -d axon -c "SELECT count(*) FROM events;"
# Should show a number that grows over time
docker compose -f deploy/docker-compose.dev.yml exec postgres \
  psql -U axon -d axon -c "SELECT event_name, count(*) FROM events GROUP BY event_name ORDER BY count DESC LIMIT 10;"
# Should show Transfer, Approval, Swap, etc.
```

If you see events accumulating in Postgres and a sensible breakdown by event name, the indexer's core pipeline is working end-to-end.

### --- PROMPT 4 END ---

---

## After Prompt 4

You have a working indexer. The remaining v1 indexer work is:

- **Backfill worker** — cold-start historical ingestion (one more prompt)
- **Fanout publisher** — Redis pub/sub for the WebSocket API (one more prompt)
- **Hardening** — better error handling, more tests, observability

These can wait for a future session. After Prompt 4, you have enough to move on to the API and SDK if you'd rather build forward.

## If something breaks

Each prompt's verification step catches problems early. If verification fails:
1. **Don't paste the next prompt yet** — that compounds errors
2. Ask Claude Code to debug the specific failure mode: `cargo check is failing with X` or `the indexer isn't connecting to Postgres`
3. Once verification passes, continue

The four prompts are independent enough that if you lose context mid-session, you can re-open Claude Code, re-read AGENTS.md, and pick up at the next prompt.

Good luck. Ping back when you've cleared all four (or sooner if something interesting happens).
