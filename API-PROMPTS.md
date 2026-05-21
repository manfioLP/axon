# API build sequence — Prompts 1 through 3

> Run these in order. **Verify each prompt's output works before pasting the next.** Same workflow as `INDEXER-PROMPTS.md`.
>
> Estimated agent time: 3-4 hours total.

---

## How to use this document

Same as before:
1. Open Claude Code in `axon-explorer/`
2. Copy one PROMPT block at a time
3. Paste, let it work, verify with the listed commands
4. If verification passes, paste the next prompt
5. If verification fails, debug or ask Claude Code to fix specific issues before continuing

**Do not paste all three prompts at once.** They depend on each other.

---

# Prompt 1 — REST API with OpenAPI

**Goal:** Hono server with typed REST endpoints, Zod schemas as source of truth, auto-generated OpenAPI spec, modular auth with permissive anonymous tier.
**Estimated time:** 60-90 minutes of agent work.

### --- PROMPT 1 START ---

Read `AGENTS.md` first if you haven't this session. Read `docs/ARCHITECTURE.md` §4 (API layer) and `docs/SPECS.md` §2.1 (live event stream) and §2.2 (SDK) for context.

Implement the REST API in `api/`. Three pieces of work: route definitions with Zod-validated schemas, modular auth middleware, and OpenAPI spec generation.

## What to build

### 1. Set up `@hono/zod-openapi`

Replace the current `Hono` import with `OpenAPIHono` from `@hono/zod-openapi`. This gives you:
- Type-safe route definitions
- Runtime request validation via Zod
- Automatic OpenAPI spec generation from the same schemas

Add dependencies:
- `@hono/zod-openapi` (route schemas)
- `@scalar/hono-api-reference` (renders the OpenAPI spec as interactive docs at `/v1/docs`)
- `zod` (likely already present)
- `pg` (likely already present)

### 2. Schema definitions in `api/src/schemas/`

Create one file per resource. Each file exports Zod schemas matching the indexer's database schema and the types declared in `sdk/src/types.ts`.

- `api/src/schemas/event.ts` — `EventSchema`, `EventListResponseSchema`, `EventStatusEnum`, `EventListQuerySchema`
- `api/src/schemas/transaction.ts` — `TransactionSchema`, response/query schemas
- `api/src/schemas/block.ts`
- `api/src/schemas/address.ts`
- `api/src/schemas/contract.ts`
- `api/src/schemas/common.ts` — `CursorSchema`, `PaginationMetaSchema`, `ErrorResponseSchema`

The schemas must match `docs/ARCHITECTURE.md` §4.1 for query parameters (`address`, `event`, `status`, `limit`, `before`) and §3 for the data shapes. Where the SDK already declares types in `sdk/src/types.ts`, **the API's Zod schemas are the source of truth and the SDK's types should match** — if there's a mismatch, the SDK is wrong, not the API. Update the SDK types to match in a follow-up step (Part 4 below).

Cursor encoding: `(block_number, log_index)` as opaque base64 string. Provide encode/decode helpers in `api/src/schemas/common.ts`.

### 3. Route definitions in `api/src/routes/`

One file per resource. Routes use the `createRoute()` helper from `@hono/zod-openapi`. Each route declaration includes path, method, request/response schemas, tags, summary, description.

Implement these endpoints (full list from `docs/ARCHITECTURE.md` §4.1):

- `GET  /v1/blocks/:number_or_hash` — single block lookup, accepts either a block number or a block hash
- `GET  /v1/blocks` — paginated list, supports `limit`, `before` (cursor)
- `GET  /v1/transactions/:hash` — single transaction
- `GET  /v1/addresses/:address` — address summary (event count, latest activity)
- `GET  /v1/addresses/:address/events` — paginated events involving this address
- `GET  /v1/addresses/:address/transactions` — paginated transactions involving this address
- `GET  /v1/contracts/:address` — contract metadata (verification status, ABI presence, etc.)
- `GET  /v1/contracts/:address/events` — paginated events emitted by this contract
- `GET  /v1/events` — paginated events with filters (`address`, `contractAddress`, `event`, `status`, `limit`, `before`)
- `GET  /v1/healthz` — already exists, keep it, but enrich it: include indexer head block number, latest event timestamp, postgres + redis connectivity status

Each route handler:
1. Parses validated input (Zod has already validated by the time the handler runs)
2. Executes a parameterized query against Postgres via `pg` (no ORM)
3. Maps DB rows to the response schema
4. Returns 404 with a typed `ErrorResponse` for missing resources
5. Returns 400 with a typed `ErrorResponse` for invalid pagination cursors

Use prepared statements / parameterized queries via `pg`. No string concatenation into SQL — that's not negotiable.

### 4. Update the SDK's types to match

The SDK in `sdk/src/types.ts` already has type declarations. After defining the Zod schemas in the API, **update `sdk/src/types.ts` to import from the API package** (via the workspace dependency that already exists). The pattern:

```typescript
// sdk/src/types.ts
export type { Event, Transaction, Block, Address, Contract } from 'axon-explorer-api/types';
```

This requires `axon-explorer-api` to export a `types` entry point. Add it to `api/package.json` exports.

Single source of truth: the API's Zod schemas. The SDK re-exports the inferred types. The web app uses the SDK. No drift possible.

### 5. Modular auth middleware

Implement the three auth modes per `docs/ARCHITECTURE.md` §7.1, selected at startup via `AUTH_MODE` env var. Files:

- `api/src/middleware/auth.ts` — exports an `authMiddleware()` function that returns the appropriate Hono middleware based on `process.env.AUTH_MODE`

The modes:
- `AUTH_MODE=none` — middleware is a passthrough. No auth checks.
- `AUTH_MODE=api_keys` — middleware checks for an `Authorization: Bearer <key>` header. If present, validates against the (stubbed for now) keys table in Postgres and attaches the user identity to the request context. If absent, the request proceeds as anonymous. **Both anonymous and authenticated requests are allowed**; the middleware only differentiates rate limits, not access.
- `AUTH_MODE=custom` — placeholder. The middleware loads `api/src/middleware/custom-auth.ts` if it exists, otherwise logs a warning and behaves like `none`.

For v1, the `api_keys` mode does not actually need a real keys table — stub it. The API key validation function returns `{ valid: true, tier: 'anonymous' }` for any missing key and `{ valid: false }` for any key that doesn't match a hardcoded test value (`AXON_TEST_KEY_42`). The user portal that generates real keys is v1.5 work. Document this clearly in code comments.

### 6. Rate limiting

Apply per-tier rate limits using a simple in-memory token bucket (no Redis dependency for v1; switch to Redis-backed later if you go multi-instance). Add `api/src/middleware/rate-limit.ts`.

Defaults:
- Anonymous tier: **60 requests per minute** per IP
- Authenticated tier: **600 requests per minute** per API key

When the limit is exceeded, return `429 Too Many Requests` with a `Retry-After` header and a typed `ErrorResponse`.

### 7. OpenAPI spec endpoint and docs UI

- Mount the auto-generated OpenAPI spec at `GET /v1/openapi.json`
- Mount the Scalar API reference UI at `GET /v1/docs` (interactive, browsable, lets developers try requests)

Both should be available without auth (they're documentation).

### 8. Database connection

The current `api/src/index.ts` imports `pg` but doesn't connect. Wire it up: create a real `pg.Pool` at startup, expose it via Hono's context (`c.get('db')`). The pool should have a reasonable size (e.g., max 20 connections). Use the `DATABASE_URL` env var that the indexer already reads.

Redis is not used in this prompt — that's Prompt 2 (WebSocket).

### 9. Startup logging

On startup, log:
- API listening port
- Auth mode in effect
- Connected to Postgres at `DATABASE_URL` (with credentials masked)
- OpenAPI docs available at `http://localhost:PORT/v1/docs`

### Verification

```bash
# Indexer should still be running from previous session work; if not:
docker compose -f deploy/docker-compose.dev.yml up -d postgres redis
cd indexer && cargo run &  # let it ingest for ~30 seconds, then Ctrl+C
# (or just point at an existing populated DB)

# Build and run the API
cd api
pnpm install
pnpm build
pnpm dev

# In another terminal, verify endpoints:
curl http://localhost:8080/v1/healthz | jq
# Should show indexer_head_block, latest_event_at, postgres: "ok"

curl 'http://localhost:8080/v1/events?limit=5' | jq
# Should return ~5 events from the indexed data

curl 'http://localhost:8080/v1/events?contractAddress=0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48&eventName=Transfer&limit=3' | jq
# Should return USDC Transfer events

curl http://localhost:8080/v1/blocks?limit=3 | jq
# Should return recent blocks

# Verify OpenAPI:
curl http://localhost:8080/v1/openapi.json | jq '.paths | keys'
# Should list all the routes

# Open in browser:
open http://localhost:8080/v1/docs
# Should show the Scalar UI with all endpoints, try-it-now buttons, schemas

# Verify auth modes:
AUTH_MODE=api_keys pnpm dev &
sleep 2
curl http://localhost:8080/v1/events?limit=1 | jq
# Should work (anonymous tier)
curl -H "Authorization: Bearer AXON_TEST_KEY_42" http://localhost:8080/v1/events?limit=1 | jq
# Should work (authenticated tier)
curl -H "Authorization: Bearer WRONG_KEY" http://localhost:8080/v1/events?limit=1 | jq
# Should return 401

# Verify rate limit:
for i in {1..70}; do curl -s -o /dev/null -w "%{http_code}\n" http://localhost:8080/v1/events?limit=1; done | sort | uniq -c
# Should show some 429s after the first 60
```

If all these pass, you're ready for Prompt 2.

### --- PROMPT 1 END ---

---

# Prompt 2 — WebSocket streaming

**Goal:** Live event stream over WebSocket at `/v1/stream`. Subscribe by contract or by address. Reconnect-with-cursor support. Handles reorgs.
**Estimated time:** 60-90 minutes of agent work.

### --- PROMPT 2 START ---

Read `AGENTS.md` if context was lost. Read `docs/ARCHITECTURE.md` §4.2 (WebSocket protocol). The REST API from Prompt 1 should be running and serving events.

This prompt implements the WebSocket endpoint and the subscription protocol. The indexer doesn't publish to Redis yet — that's Prompt 3. For now, build the WebSocket plumbing against a Redis channel that's empty; verification in this prompt is purely structural (connections work, subscriptions register, the protocol is correct), with the live data flow verified end-to-end in Prompt 3.

## What to build

### 1. WebSocket endpoint

Add `api/src/routes/stream.ts`. The endpoint is `GET /v1/stream` upgrading to WebSocket. Hono supports WebSocket via `@hono/node-ws` — add this dependency.

The WebSocket handler maintains per-connection state:
- A `Set<Subscription>` for active subscriptions on this connection
- A `lastDeliveredCursor: string | null` for reconnection
- A unique connection ID for logging

### 2. Subscription protocol

Implement the wire protocol from `docs/ARCHITECTURE.md` §4.2 exactly. Frames are JSON. Validate every incoming frame with Zod.

**Client → server frames:**

```typescript
type SubscribeFrame = {
  type: 'subscribe';
  id: string;  // client-chosen subscription ID
  filter:
    | { contractAddress: string; eventName?: string; status?: EventStatus[] }
    | { address: string; status?: EventStatus[] };
  cursor?: string;  // optional resume cursor
};

type UnsubscribeFrame = {
  type: 'unsubscribe';
  id: string;
};

type PingFrame = {
  type: 'ping';
};
```

**Server → client frames:**

```typescript
type EventFrame = {
  type: 'event';
  subscriptionId: string;
  cursor: string;
  event: Event;  // same type as in REST responses
};

type RewindFrame = {
  type: 'rewind';
  subscriptionId: string;
  fromBlock: number;
  toBlock: number;
};

type ErrorFrame = {
  type: 'error';
  subscriptionId?: string;
  code: string;
  message: string;
};

type SubscribedFrame = {
  type: 'subscribed';
  id: string;
  cursor: string | null;  // cursor from which streaming starts
};

type PongFrame = {
  type: 'pong';
};
```

### 3. Redis pub/sub subscriber

Add `api/src/streaming/redis-subscriber.ts`. On API startup, create a single Redis subscriber connection. Subscribe to a wildcard pattern: `events:*` (per `docs/ARCHITECTURE.md` §3.4 — channel granularity is `(chain_id, contract_address)`). On message received:
1. Parse the message (decoded event JSON)
2. Look up which connections + subscriptions are interested (based on filter matching)
3. Push to the appropriate sockets

Use `ioredis` (already in deps from the scaffold).

### 4. Subscription registry

Add `api/src/streaming/registry.ts`. In-memory registry mapping:
- Per-contract subscribers: `Map<contractAddress, Set<{ ws, subscriptionId, filter }>>`
- Per-address subscribers: `Map<address, Set<{ ws, subscriptionId, filter }>>`

On `subscribe` frame: add the subscription to the appropriate index.
On `unsubscribe` frame, or connection close: remove the subscription from the index.

The Redis subscriber consults this registry on every incoming message. For each message, find all matching subscriptions (event matches contract filter, AND/OR event matches address filter — the address index matches events where the address appears in any topic or as the contract). Push to the matching connections.

### 5. Reconnect-with-cursor support

When a client sends `subscribe` with a `cursor` field:
1. First, query Postgres for events matching the filter from `cursor` to "now" (or up to a reasonable limit like 1000 events to avoid huge replays)
2. Push those events to the client via `event` frames, each with its own cursor
3. Then start live streaming via the Redis subscriber path

This is the "replay missed events on reconnect" behavior. Don't make it more sophisticated than that — keep the replay bounded so a client with a very old cursor doesn't blow up the server.

### 6. Reorg frames

The indexer's fanout (Prompt 3) will publish reorg events as a special message type on a dedicated channel (e.g., `reorgs:1` for chain 1). The WebSocket layer subscribes to this channel separately. On reorg messages, the WebSocket fans out `rewind` frames to all currently-connected clients whose subscriptions might be affected (i.e., subscriptions that received events from the rewound block range).

Don't get fancy about precision here — sending a rewind frame to clients that didn't receive any events from the rewound range is harmless (they just have nothing to discard). Better to over-send than to miss.

### 7. Ping/pong + idle timeout

- Server sends `pong` in response to client `ping`.
- Server closes connections idle for >5 minutes (no frames received).
- Client SDK is responsible for sending `ping` periodically; the API doesn't proactively ping.

### 8. Rate limiting on subscribe

Don't rate-limit incoming messages on established WebSocket connections — that's silly. But do rate-limit the *opening* of new connections (per IP / API key). Reuse the same rate limit middleware from Prompt 1, applied to the upgrade endpoint.

### 9. Update OpenAPI

Add the WebSocket endpoint to the OpenAPI spec. The OpenAPI v3 spec has `x-`-prefixed conventions for WebSocket; you can also use `AsyncAPI` as a sibling spec at `/v1/asyncapi.json`. Whatever's least friction. Document the wire protocol in the description field if nothing else.

### Verification

```bash
# API server running (from Prompt 1)
pnpm dev

# In another terminal — use wscat or websocat
# Install if needed: brew install websocat

# Open a connection
websocat ws://localhost:8080/v1/stream

# Send a subscribe frame:
{"type":"subscribe","id":"test1","filter":{"contractAddress":"0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48","eventName":"Transfer"}}

# Should receive:
# {"type":"subscribed","id":"test1","cursor":null}

# Since Prompt 3 isn't done yet, no events will flow. But:
# - The connection should stay open
# - You should be able to send and receive ping/pong
{"type":"ping"}
# → {"type":"pong"}

# Subscribe with a cursor (test the replay path)
{"type":"subscribe","id":"test2","filter":{"address":"0xVITALIK..."},"cursor":"<some valid cursor from the REST API>"}
# Should replay events from that cursor (if any in the DB), then wait

# Open OpenAPI docs in browser
open http://localhost:8080/v1/docs
# Should now show the WebSocket endpoint documented
```

Live event flow verification happens in Prompt 3. For now, verify the protocol is correct and connections behave as designed.

### --- PROMPT 2 END ---

---

# Prompt 3 — Indexer fanout publisher

**Goal:** The indexer publishes decoded events to Redis pub/sub. Combined with Prompt 2, the WebSocket now streams live events to connected clients.
**Estimated time:** 45-60 minutes of agent work.

### --- PROMPT 3 START ---

Read `AGENTS.md` if context was lost. The API from Prompts 1-2 is running. The indexer from the previous session is writing events to Postgres but not publishing them anywhere.

This prompt adds the fanout publisher to the indexer. After this, the full pipeline runs end-to-end: chain → indexer → Postgres + Redis → API → connected WebSocket clients.

## What to build

### 1. `indexer/src/fanout_publisher.rs`

A new task that consumes from the `DecodedBus` alongside the existing `db_writer` task. **Critical:** this task must consume from the bus independently of the db_writer. Both consumers receive every message; one writes to Postgres, the other publishes to Redis. Do not chain them sequentially — that would make Redis publish latency gate database writes (or vice versa).

Implementation:
- Connect to Redis using the `REDIS_URL` env var (already in `env.rs`)
- For each `DecodedBlockBatch` received: iterate events, publish each one to channel `events:{chain_id}:{contract_address}` (lowercase hex, no `0x` prefix to keep channel names sane). The payload is the JSON-serialized `DecodedEvent`.
- For each `Rewind`: publish a single message to channel `reorgs:{chain_id}` with `{ from_block, to_block, chain_id }`.

On Redis errors: log at `warn`, retry with exponential backoff (1s → 30s capped). **Do not block the bus consumer on Redis errors.** If Redis is down for an extended period, just drop messages — the WebSocket layer will recover via cursor replay on reconnect. The database is the durable source of truth; Redis is best-effort transport.

### 2. Wire it into main.rs

The current main.rs creates one bus consumer (db_writer). Now it needs two. The pattern is to wrap the `DecodedBus` in a fanout-channel mechanism so multiple consumers each receive every message. Two reasonable approaches:

**Option A: tokio broadcast channel.** Replace the existing mpsc with a broadcast channel. Each consumer (db_writer, fanout_publisher) gets its own receiver. Lagging consumers risk dropping messages, but broadcast handles this gracefully via `RecvError::Lagged`.

**Option B: explicit forwarder task.** Keep the existing mpsc. Add a small task that reads from it and writes to two downstream mpscs (one per consumer). Slightly more code, no lag-drop concern.

Pick whichever you prefer. Option A is more idiomatic; Option B is more explicit. The choice doesn't affect correctness, just style.

Update main.rs to spawn both tasks. On shutdown, wait for both to drain (within reason; cap at e.g., 5 seconds).

### 3. Graceful shutdown drain

While you're touching main.rs, fix the known issue from the previous session: SIGTERM/Ctrl+C currently discards buffered db_writer events because the 2-second flush interval hasn't elapsed.

Implementation:
- Add a `shutdown_signal: CancellationToken` (use `tokio_util::sync::CancellationToken`) passed to all consumer tasks
- On Ctrl+C or SIGTERM, cancel the token
- Consumers respond to cancellation by flushing immediately (drain in-memory buffer to Postgres / Redis), then exit
- Main task waits for all consumers to finish (with a 10-second timeout as a safety net)

Add `tokio-util` to `Cargo.toml` if not already present.

### 4. Update env validation

The fanout publisher requires `REDIS_URL`. The existing `env.rs` already validates it, but verify the API and indexer both fail clearly with a missing/malformed `REDIS_URL`. Standardize the error message across both.

### 5. Logging

The fanout publisher should log:
- On startup: "connected to Redis at <masked URL>"
- On every flush of N events to a contract channel: at `debug` level, to avoid spam. At `info` level, log periodic summaries: "fanout: published 4521 events in last 60s across 87 contracts."
- On Redis errors: warn-level with the error
- On retries: info-level with the backoff duration

### Verification

End-to-end pipeline test:

```bash
# 1. Bring up infra
docker compose -f deploy/docker-compose.dev.yml up -d postgres redis

# 2. Run the indexer (now with fanout)
cd indexer
cargo run
# Wait for "ready" log

# 3. In another terminal, run the API
cd api
pnpm dev

# 4. In a third terminal, connect via WebSocket
websocat ws://localhost:8080/v1/stream

# 5. Subscribe to USDC Transfer events
{"type":"subscribe","id":"usdc-transfers","filter":{"contractAddress":"0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48","eventName":"Transfer"}}

# Within ~12-24 seconds (next mainnet block), you should see live events flowing:
# {"type":"event","subscriptionId":"usdc-transfers","cursor":"...","event":{...}}
# {"type":"event","subscriptionId":"usdc-transfers","cursor":"...","event":{...}}
# ... (a couple hundred per block during active mainnet)

# 6. Test address-based subscriptions
{"type":"subscribe","id":"address1","filter":{"address":"0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"}}
# (Vitalik's address — events involving him will appear here when they happen)

# 7. Test ping/pong stays alive
{"type":"ping"}
# → {"type":"pong"}

# 8. Test reconnect with cursor
# Note a recent cursor from the REST API:
curl 'http://localhost:8080/v1/events?contractAddress=0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48&limit=1' | jq -r '.nextCursor'
# Close the websocat connection (Ctrl+D), reopen, subscribe with that cursor:
{"type":"subscribe","id":"usdc-transfers","filter":{"contractAddress":"0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48","eventName":"Transfer"},"cursor":"<paste>"}
# Should replay events from that cursor to now, then resume live streaming

# 9. Verify graceful shutdown
# In the indexer terminal: Ctrl+C
# Watch for "flushing buffered events..." log, then "shutdown complete"
# The events from the final partial batch should still appear in Postgres:
docker compose -f deploy/docker-compose.dev.yml exec postgres \
  psql -U axon -d axon -c "SELECT count(*) FROM events;"
# Number should match expectation (no events lost on shutdown)
```

If you see live events flowing through the WebSocket, the full pipeline is working end-to-end. This is a significant milestone.

### --- PROMPT 3 END ---

---

## After Prompt 3

**You have a working backend.** Chain → Rust indexer → Postgres + Redis → TypeScript API → REST endpoints + live WebSocket stream → ready for SDK + frontend.

This is the right moment to take stock, optionally commit + push, and decide whether to continue with the SDK in the same session or call it.

The natural next steps (future sessions):
- **SDK Prompt 1:** Replace the stub methods in `sdk/src/` with real implementations that hit the API
- **Web Prompt 1:** Minimal live-stream view at `/` using the SDK
- **Web Prompt 2:** Address/transaction/contract/block pages
- **Verification flow:** Sourcify integration + manual verification form

## If something breaks

Same as last time:
1. **Don't paste the next prompt yet**
2. Ask Claude Code to debug the specific failure
3. Continue when verification passes

Each prompt's output is a clean checkpoint. After Prompt 1, you have a working REST API. After Prompt 2, you have a WebSocket endpoint (even if data doesn't flow yet). After Prompt 3, the full pipeline is live.

Good luck.
