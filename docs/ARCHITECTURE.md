# Axon Explorer — Architecture

**Status:** design draft (v0.1.0)
**Companion documents:** `SPECS.md`, `architecture.html`, `roadmap.html`, `architecture.json`

This document describes the technical architecture of Axon Explorer in enough detail to build from. It assumes familiarity with EVM concepts (blocks, transactions, events, ABIs, storage slots, reorgs).

---

## 1. System overview

Axon Explorer has five logical layers, each with a single clear responsibility:

1. **Chain sources** — EVM nodes that emit blocks, logs, and (in v2) pending transactions.
2. **Indexer (Rust)** — async service that ingests, decodes, stores, and fans out chain data.
3. **Data stores** — Postgres + Timescale (durable) and Redis (cache + pub/sub).
4. **API layer (TypeScript)** — read-only REST and WebSocket service serving clients.
5. **Clients** — Axon Explorer's own Next.js web app, plus any third-party app using `@axon/sdk`.

The architecture follows two rules that aren't negotiable:

- **The indexer is the only writer to Postgres.** The API is read-only. Mutations to indexed state happen exclusively as a result of observing on-chain events.
- **All decoded events flow through one ingestion bus.** v1 has one source feeding the bus (confirmed blocks). v2 features add additional sources (mempool, replay) without restructuring downstream consumers.

---

## 2. Indexer (Rust)

The indexer is the most complex piece of v1 and the place where most engineering judgment is visible. It is a single Rust binary structured as a set of async tasks coordinated through Tokio channels.

### 2.1 Tasks

#### Block follower
Subscribes to `newHeads` on a WebSocket RPC. On each new head:
1. Compares against the local chain tip to detect reorgs.
2. On a clean append, fetches the new block's logs via `eth_getLogs` and dispatches them to the event decoder.
3. On a detected reorg, emits a rewind event upstream and re-fetches the new canonical chain from the divergence point.

Reorg handling is a first-class concern, not an afterthought. The block follower owns the local notion of "chain tip" and is the source of truth for which blocks downstream consumers should consider canonical.

#### Backfill worker
Runs at cold start and after recovery. Chews through historical block ranges in parallel batches, typically 1000–10000 blocks per `eth_getLogs` call depending on the RPC provider's limits. Results stream into the event decoder identically to the live path — the same downstream code paths handle both.

#### Event decoder
For each raw log:
1. Look up the contract's ABI in Postgres.
2. If found, decode the log against the matching event in the ABI. Produce a typed `DecodedEvent` with named parameters and inferred types.
3. If no ABI is available, fall back to looking up the event signature by topic-0 hash against `4byte.directory` (cached locally). Produce a best-effort `DecodedEvent` with a low-confidence flag.
4. If even the fallback fails, produce an `UndecodedEvent` carrying the raw topics and data — preserving the information rather than dropping it.

#### Ingestion bus
A set of Tokio MPSC channels through which all decoded events flow. Conceptually a single bus; implemented as one channel per downstream consumer (DB writer, fan-out publisher) so backpressure on one consumer doesn't stall the other.

**This is the v2 extension point.** The bus is designed so additional ingestion sources can register and push events through the same downstream pipeline without modifying consumers. v1 has one source; v2 mempool adds a second; v2 replay (if needed for protocol-specific reconstruction) would add a third.

#### DB writer
Consumes from the ingestion bus, batches inserts (typically 100–1000 events per batch), and writes to Postgres. Uses `COPY`-style bulk inserts for backfill volumes; standard `INSERT ... ON CONFLICT` for steady-state. Idempotent on the natural key `(chain_id, block_number, transaction_index, log_index)` so reprocessing the same events is safe.

#### Fan-out publisher
Consumes from the ingestion bus in parallel with the DB writer. For each decoded event, publishes a serialized message to a Redis pub/sub channel keyed by event characteristics (contract address, event signature). The WebSocket API subscribes to relevant channels.

The reason this is a separate task (rather than the DB writer doing both) is to ensure that live stream latency isn't gated on database write latency. Live consumers see events as soon as they're decoded; the database is eventually consistent on the order of milliseconds.

### 2.2 Concurrency model

```
[Block follower]   [Backfill worker]
       \              /
        v            v
     [Event decoder]                       <- shared, stateless, parallel
            |
            v
     [Ingestion bus]                       <- mpsc channels with bounded capacity
           / \
          v   v
   [DB writer] [Fan-out publisher]         <- consumers; backpressure independent
```

Bounded channels enforce backpressure. If Postgres is slow, the DB writer's channel fills up and the upstream tasks slow down. The fan-out publisher continues unaffected. If Redis is slow, the fan-out publisher's channel fills up; the DB writer continues unaffected.

### 2.3 Critical libraries

- **alloy** — modern EVM client library, successor to `ethers-rs`. WebSocket + HTTP transports, type-safe ABI handling, log decoding primitives.
- **tokio** — async runtime.
- **sqlx** — async Postgres client with compile-time-checked queries.
- **deadpool-redis** — Redis client with connection pooling.
- **serde** + **serde_json** — serialization for pub/sub messages.

---

## 3. Data layer

### 3.1 Postgres + Timescale

Postgres is the durable store. The TimescaleDB extension adds time-series-aware partitioning for tables where it earns its keep.

**TimescaleDB is required, not optional.** On startup the indexer runs `SELECT extversion FROM pg_extension WHERE extname = 'timescaledb'` and exits with code 1 if the extension is missing. The reference `docker-compose.dev.yml` uses the `timescale/timescaledb` image so this passes out of the box; self-hosters using plain Postgres must enable the extension themselves.

**Hypertables (Timescale-managed, time-partitioned):**
- `events` — every decoded event, partitioned on `block_timestamp`
- `transactions` — full tx records, partitioned on `block_timestamp`
- `blocks` — block metadata, partitioned on `timestamp`

**Retention.** All three hypertables have Timescale retention policies driven by the `RETENTION_DAYS` env var (default: `3`; `0` disables retention). The schema migration creates policies with a sensible default; on every startup the indexer reconciles the configured value against the current policy and updates it if they differ. This is what keeps the reference instance's disk usage bounded on a single small VPS.

**Regular tables:**
- `contracts` — address, ABI, source code (if verified), `storage_layout` (used in v2 but stored from v1), verification metadata
- `addresses` — labels, ENS reverse records, classification metadata
- `pending_transactions` — v2 only; not present in v1 but the schema reservation is documented

### 3.2 Events table schema (the central table)

```sql
CREATE TYPE event_status AS ENUM ('pending', 'confirmed', 'dropped', 'finalized');

CREATE TABLE events (
  chain_id          INT          NOT NULL,
  block_number      BIGINT       NOT NULL,
  block_timestamp   TIMESTAMPTZ  NOT NULL,
  transaction_hash  BYTEA        NOT NULL,
  transaction_index INT          NOT NULL,
  log_index         INT          NOT NULL,
  contract_address  BYTEA        NOT NULL,
  event_signature   BYTEA,                    -- topic-0 hash
  event_name        TEXT,                     -- decoded name, NULL if undecoded
  decoded_params    JSONB,                    -- decoded parameters, NULL if undecoded
  raw_topics        BYTEA[]      NOT NULL,
  raw_data          BYTEA        NOT NULL,
  status            event_status NOT NULL DEFAULT 'confirmed',
  decode_confidence SMALLINT     NOT NULL,    -- 100 = ABI match, 50 = 4byte fallback, 0 = undecoded
  PRIMARY KEY (chain_id, block_number, transaction_index, log_index)
);

SELECT create_hypertable('events', 'block_timestamp');

CREATE INDEX events_by_contract ON events (contract_address, block_timestamp DESC);
CREATE INDEX events_by_address ON events (chain_id, block_timestamp DESC)
  WHERE event_name IN ('Transfer', 'Approval');  -- partial index for common queries
CREATE INDEX events_by_signature ON events (event_signature, block_timestamp DESC);
```

The `status` enum is v1's single most important v2-readiness decision. v1 only ever writes `confirmed`. v2 mempool adds `pending` and `dropped`. No schema migration required.

### 3.3 Contracts table schema (the second-most-important)

```sql
CREATE TABLE contracts (
  chain_id        INT     NOT NULL,
  address         BYTEA   NOT NULL,
  bytecode_hash   BYTEA,
  abi             JSONB,                  -- present if verified
  source_code     TEXT,                   -- present if verified
  compiler_version TEXT,
  storage_layout  JSONB,                  -- present if verified, used by v2 replay
  verified_at     TIMESTAMPTZ,
  PRIMARY KEY (chain_id, address)
);
```

The `storage_layout` column is critical. v1 doesn't query it, but the verification flow captures and stores it from day one. Without this, v2 replay would require re-verifying every contract — a costly retroactive operation.

### 3.4 Redis

Redis serves two purposes:

**Cache.** Hot REST endpoints (`/address/:addr/summary`, `/blocks/latest`, etc.) are cached with short TTLs (5–60 seconds depending on volatility). Cache invalidation on relevant events from the indexer's fan-out, where applicable.

**Pub/sub.** The indexer's fan-out publisher writes to Redis pub/sub channels; the WebSocket API subscribes to relevant channels per connected client. Channel granularity is by `(chain_id, contract_address)` — fine enough to scale but coarse enough that we don't blow up the channel count.

---

## 4. API layer

The API is a TypeScript service (Hono framework, Node or Bun runtime). It is read-only against Postgres and Redis. It speaks two protocols.

### 4.1 REST

Standard read endpoints:

```
GET  /v1/blocks/:number_or_hash
GET  /v1/blocks?limit=&before=
GET  /v1/transactions/:hash
GET  /v1/addresses/:address
GET  /v1/addresses/:address/events?event=&limit=&before=
GET  /v1/addresses/:address/transactions?limit=&before=
GET  /v1/contracts/:address
GET  /v1/contracts/:address/events?event=&limit=&before=
GET  /v1/events?address=&event=&status=&limit=&before=
```

All list endpoints use cursor-based pagination via the `before` parameter (last-seen `(block_number, log_index)` opaquely encoded). No offset/limit, which doesn't scale.

The `status` filter on `/v1/events` accepts the same enum as the database. v1 only ever returns `confirmed`; querying for `pending` returns an empty result. The API doesn't error on the filter — it's reserved for v2.

### 4.2 WebSocket

```
ws://api.axon-explorer.poldo.pro/v1/stream
```

Clients send subscription frames. There are two filter shapes:

**Filter by contract (events emitted by a specific contract):**
```json
{
  "type": "subscribe",
  "id": "client-chosen-id",
  "filter": {
    "contract_address": "0x...",
    "event_name": "Transfer",
    "status": ["confirmed"]
  },
  "cursor": "optional-resume-cursor"
}
```

**Filter by participating address (events where the address appears anywhere in topics or call data):**
```json
{
  "type": "subscribe",
  "id": "client-chosen-id",
  "filter": {
    "address": "0x...",
    "status": ["confirmed"]
  },
  "cursor": "optional-resume-cursor"
}
```

The two shapes are mutually exclusive within a single subscription (you choose one or the other). Multiple subscriptions per connection are supported, each with its own filter.

Server sends event frames:

```json
{
  "type": "event",
  "subscription_id": "client-chosen-id",
  "cursor": "opaque-cursor",
  "event": {
    "chain_id": 1,
    "block_number": 19000000,
    "transaction_hash": "0x...",
    "log_index": 42,
    "contract_address": "0x...",
    "event_name": "Transfer",
    "params": { "from": "0x...", "to": "0x...", "value": "1000000000000000000" },
    "status": "confirmed"
  }
}
```

**Reconnect-with-cursor protocol.** Every event frame includes a `cursor` field. On reconnection, the client passes the last-received cursor in its subscribe frame; the server replays missed events from a ring buffer (last ~5 minutes of events kept in memory per channel) before resuming live streaming. Events older than the buffer require a REST backfill.

**Reorg frames.** When the indexer detects a reorg, the WebSocket API sends a rewind frame to affected subscribers:

```json
{ "type": "rewind", "from_block": 19000000, "to_block": 18999998 }
```

Clients are expected to discard events from `to_block + 1` through `from_block` and re-fetch via REST if needed.

---

## 5. SDK

The SDK is a thin TypeScript wrapper around the REST and WebSocket APIs. Its purpose is type safety, ergonomics, and a stable public contract.

### 5.1 Public surface

```typescript
import { Axon } from '@axon/sdk';

const client = new Axon({ apiUrl: 'https://api.axon-explorer.poldo.pro', chainId: 1 });

// REST
const events = await client.events.list({ address: '0x...', eventName: 'Transfer', limit: 100 });
const tx     = await client.transactions.get('0x...');
const block  = await client.blocks.get(19000000);
const addr   = await client.addresses.get('0x...');

// WebSocket
const subscription = client.events.subscribe(
  { address: '0x...', eventName: 'Transfer' },
  (event) => console.log(event)
);

await subscription.close();

// v2-ready (throw NotImplementedError in v1)
const pending  = await client.mempool.list({ address: '0x...' });
const state    = await client.state.get('0x...', { atBlock: 18000000 });
```

### 5.2 v2-readiness

The SDK's type definitions include `PendingTransaction`, `HistoricalState`, `TransactionStatus`, and related types from v1. The methods that would return them are defined and typed correctly, but throw a clearly-marked `NotImplementedError` until v2 ships. This means:

- v1 users see the v2 surface but get a runtime error if they call it
- v2 ships with no breaking changes to the SDK's public types

Publishing v2 only requires implementing the method bodies, not changing the type signatures.

---

## 6. Frontend

The Next.js 14 app is a thin consumer of the API. Pages are server-rendered for fast first paint; live updates come via WebSocket.

**Routing convention.** The root path is the working explorer — not a marketing page. This follows the Etherscan/Blockscout convention and positions the project as a peer to those tools. Project context and pitch live at `/about`.

**Pages:**
- `/` — explorer home: live event stream as the visual centerpiece, search bar at top, panels for latest blocks and latest transactions
- `/address/:address` — address summary, recent activity, live event feed
- `/tx/:hash` — transaction detail with decoded calls and events
- `/contract/:address` — contract page with verified source, ABI explorer, live event feed
- `/block/:number` — block detail
- `/about` — what Axon Explorer is, why it exists, links to GitHub and docs. The portfolio entry on poldo.pro links here.
- `/docs` — SDK documentation and API reference (generated from TypeScript source)
- `/architecture` — interactive architecture diagram (the `architecture.html` artifact)
- `/roadmap` — roadmap page (the `roadmap.html` artifact)
- `/portal` — SIWE sign-in, API key management, usage stats (hosted instance only)

**Persistent header.** A single header is rendered across all routes. It contains the search bar (always reachable), the Axon Explorer wordmark linking back to `/`, and links to `/about`, `/docs`, GitHub, and `/portal` (login button when signed out, account menu when signed in). This is how the "what is this?" question gets answered without forcing every visitor through a marketing page.

**State management:**
- TanStack Query for REST data with smart caching
- A single shared WebSocket connection managed at the app level, with per-page subscription/unsubscription
- Wagmi + viem + ConnectKit for wallet connection (used for the watch list and user portal)

---

## 7. Deployment, openness, and auth

**Open source by default.** The entire stack is MIT-licensed. Self-hosting is a first-class deployment mode supported by the same Docker Compose configuration used by the reference instance.

**Reference instance.** Single hosted deployment at `axon-explorer.poldo.pro` (frontend) and `api.axon-explorer.poldo.pro` (API). Runs on a single Hetzner CX22 VPS (€4.59/mo, 2 vCPU, 4 GB RAM, 40 GB disk) with Postgres + Timescale, Redis, the indexer, and the API all co-located via Docker Compose. With `RETENTION_DAYS=3` (the default) and Timescale compression, steady-state disk usage stays around ~5 GB. The frontend deploys to Vercel and points at the API hostname. This is both the public demo and a usable free service; rate limits are tuned to keep the bill bounded.

**No backups in v1.** The reference instance does not back up Postgres. The indexer mirrors chain state, not generates it — if the database is lost, re-indexing restores everything within hours. The cost of backup tooling (storage, key management, restore drills) isn't justified at this scale. Self-hosters who want backups add their own `pg_dump` cron.

**Self-hosting target.** The same codebase runs on a single small VPS. One Docker Compose file. Configuration via environment variables: chain ID, RPC URLs, Postgres connection string, Redis URL, auth mode, `RETENTION_DAYS`.

### 7.1 Auth modes

The API server selects one auth mode at startup via the `AUTH_MODE` env var:

- `none` — all endpoints public. Suitable for private deployments behind a firewall or for personal/dev use.
- `api_keys` (default for the reference instance) — anonymous callers get a baseline rate limit; wallet-signed-in users with generated keys get higher limits. The user portal (a few pages in the Next.js frontend) handles wallet sign-in via SIWE, API key generation, and rate-limit tier selection.
- `custom` — operators implement an `AuthMiddleware` interface in TypeScript and the server uses it instead of the built-in modes.

The SDK is auth-agnostic: it accepts an optional `apiKey` and otherwise has no opinions about how the server authenticates.

### 7.2 Infrastructure (reference instance)

- Indexer: single Rust binary on the VPS
- API: TypeScript service on the same VPS (or split if needed)
- Postgres + Timescale: managed (Neon, Railway, or self-managed)
- Redis: managed (Upstash) or self-managed
- Frontend: Vercel (free tier) pointing at the API hostname

### 7.3 RPC providers

- Alchemy as primary (free tier covers v1 ingestion volume)
- A second provider (QuickNode trial, public RPC, or a self-run node) as fallback
- The indexer fails over on rate-limit errors and 5xx responses

---

## 8. v2 architectural impact

If and when v2 features ship, here is what changes:

### Mempool ingestion
- A new ingestion source registers on the bus and pushes events with `status = 'pending'`
- The DB writer routes pending events to the `pending_transactions` table (separate from the events hypertable to avoid polluting it with churn)
- A new lifecycle resolver task cross-references new confirmed blocks against the pending set and emits status-transition events
- The fan-out publisher and WebSocket protocol already support `status` from v1; no changes needed there
- Configuration adds `mempool_enabled: bool` per chain

### Replay state from block N
- A new API endpoint `GET /v1/contracts/:address/state?at_block=N` (and SDK method) calls the archive RPC and decodes against the stored storage layout
- A Redis cache layer with eternal TTL stores `(chain_id, address, slot, block_number) → value`
- A new task in the indexer handles range queries with rate-limited parallel fetching for historical time series
- The frontend adds a time-travel slider to contract pages
- No schema changes — `storage_layout` is already in the contracts table from v1

Both features are independently scoped, do not depend on each other, and do not block any other future work.

---

## 9. What this architecture optimizes for

- **Clarity over cleverness.** Standard patterns (separate ingester / API / frontend, Postgres for durable storage, Redis for cache + pub/sub) executed well. No exotic tech.
- **v1 ship velocity.** Six weeks is tight. Every choice that adds days for marginal gain is rejected.
- **v2 additivity.** The places where v2 features will land are pre-shaped so that adding them doesn't require ripping anything out.
- **Operational simplicity.** A single team (one person) can run all of this. No Kubernetes, no microservices, no event streaming platforms. Postgres and Redis are the only durable infrastructure.
- **Honest scope.** This architecture does not claim to scale to Etherscan's traffic. It is sized for a portfolio-grade product that demonstrates good engineering judgment, with clear paths to scaling if needed.

---

## 10. What this architecture deliberately does not address

- Horizontal scaling of the indexer (single instance per chain is fine for v1)
- Multi-region deployment (single region is fine for v1)
- Authentication / API keys / rate limiting beyond Cloudflare-level basics (out of scope for v1)
- Token price oracles or fiat conversion
- NFT-specific data flows
- Cross-chain unification (different chains = different deployments, period)

These are not problems v1 has, and pre-solving them would dilute the focus on the two things v1 is actually about: live event streaming and a developer-first SDK.
