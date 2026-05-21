# Axon Explorer — Product Specs

**Status:** design draft (v0.1.0)
**Working name:** Axon Explorer (subject to change)

---

## 1. What this is

Axon Explorer is a real-time, developer-first EVM blockchain explorer. It exists to demonstrate that an explorer can do two things existing players don't do well: stream chain activity to the browser as it happens, and expose every piece of indexed data through a typed TypeScript SDK that other developers can build on.

It targets Ethereum mainnet as the v1 primary deployment, with an architecture that allows the same codebase to be deployed against any EVM-compatible chain (Base, Optimism, Arbitrum, Polygon, Linea, Scroll, zkSync, BNB) via configuration alone. Cross-chain unification is explicitly out of scope: one deployment indexes one chain (the Blockscout model).

---

## 2. v1 scope — what ships

### 2.1 Pillar one: live event stream

The marquee feature. Every decoded event from Ethereum mainnet flows in near-real-time (sub-second target end-to-end latency) from the chain to the browser. Users can filter by address, contract, event name, or topic. The stream renders as a continuously updating feed with rich, decoded payloads — not raw hex.

**Concrete capabilities:**
- Open a contract page → see its events streaming in live
- Open an address page → see all events involving that address streaming in live
- Open the global stream → see all events across the chain, filterable
- Connect a wallet → "follow my addresses" with live updates
- Subscribe to specific event signatures across all contracts (e.g. "every Transfer event for tokens worth >$10k")

**What makes this technically substantive:**
- WebSocket fan-out from a centralized indexer to many simultaneous client connections
- Per-connection filter sets evaluated server-side
- Reorg handling that propagates rewind events to subscribers
- Reconnect-with-cursor protocol so clients don't miss events across disconnections

### 2.2 Pillar two: first-class TypeScript SDK

Published as `@axon/sdk` to npm. The SDK is the public contract between Axon Explorer and the developer ecosystem. Any data the web app can show, the SDK can query.

**Surface area:**
- Typed REST client: events, transactions, blocks, addresses, contracts
- Typed WebSocket client with two subscription filter shapes:
  - **By contract** — `{ contractAddress, eventName? }` for "events emitted by this contract"
  - **By address** — `{ address }` for "events where this address is a participant (anywhere in topics or call data)"
- Built-in reconnection logic and cursor-based replay
- Type definitions for v2 features exist from day one — methods that would return them throw `NotImplementedError`, ensuring v2 is additive rather than a breaking change

**Why this is part of v1, not a "maybe later":**
- It is what makes Axon Explorer a piece of infrastructure rather than just a website
- It forces the API surface to be designed for general consumption, not just to power the in-house frontend
- It is the artifact other developers will discover and try, even if they never visit the website

### 2.3 Supporting features in v1

- **Standard explorer pages** for addresses, transactions, blocks, and contracts. Sufficient to be a usable explorer, not aiming for Etherscan-grade completeness.
- **Contract verification** flow: submit Solidity source code, receive ABI and storage layout. The storage layout is stored even though v1 doesn't use it (v2 will).
- **Search**: by address, tx hash, block number, ENS name.
- **Watch list**: connected wallet sees a personal dashboard of watched addresses with live updates.
- **User portal**: wallet-based sign-in (SIWE) for the hosted instance. Generates API keys, shows usage stats, manages rate-limit tier. Optional in self-hosted deployments — operators can run with no auth, anonymous API keys, or full portal.
- **Bounded retention** via `RETENTION_DAYS` (default: `3`). The indexer creates Timescale retention policies on `events`, `transactions`, and `blocks` so the database stays small on a $5/mo VPS. Set `RETENTION_DAYS=0` to disable retention (unbounded growth — self-hoster's choice). Backfill cold-start fetches the last `RETENTION_DAYS × 7200` blocks from chain head (Ethereum produces ~7200 blocks/day); with retention disabled, the indexer backfills the last 100,000 blocks (~14 days) instead of trying to walk from genesis.

### 2.4 Site information architecture

Axon Explorer follows the convention established by Etherscan, Blockscout, and Otterscan: **the root path is the working explorer, not a marketing page.** A visitor landing on `axon-explorer.poldo.pro` immediately sees the live event stream and the search bar — the product *is* the pitch. Context for what the project is, who built it, and how to use it lives at `/about`.

| Route | Purpose |
|---|---|
| `/` | Explorer home — live event stream as the visual centerpiece, search bar prominent, panels for latest blocks and latest transactions |
| `/address/:address` | Address page with live event feed for that address |
| `/tx/:hash` | Transaction page with decoded calls and events |
| `/block/:number` | Block page |
| `/contract/:address` | Contract page with verified source, ABI explorer, live event feed |
| `/about` | What Axon Explorer is, why it exists, the pitch, links to GitHub and SDK docs. The "marketing page" lives here, not at `/`. |
| `/docs` | SDK documentation and API reference |
| `/architecture` | The interactive architecture diagram (the `architecture.html` we built) |
| `/roadmap` | The roadmap page (the `roadmap.html` we built) |
| `/portal` | User portal — SIWE sign-in, API key management, usage stats |

**Why `/` is the explorer and not the landing page:**

1. The live stream is the project's core differentiator. Seeing it work is more persuasive than any prose about it.
2. Real users (anyone pasting an Axon link to a friend) shouldn't have to click through a marketing page to reach the product.
3. Following the convention of Etherscan/Blockscout positions Axon Explorer as a peer to those tools, not as a portfolio piece pretending to be a product.
4. The "what is this?" question is answered by a small persistent context strip in the header (always-visible links to "About," "GitHub," "Docs") plus the dedicated `/about` page for anyone who wants the full pitch.

**Linking from the personal portfolio:** the portfolio entry on poldo.pro points to `axon-explorer.poldo.pro/about` — that's the page that explains the project in context. Reviewers who want to see the working product click through from there to `/`.

### 2.5 Explicit non-goals for v1

- Mempool view (v2 feature, mapped but unbuilt)
- Historical state replay (v2 feature, mapped but unbuilt)
- Multi-chain deployment (architecturally possible, operationally one chain at launch)
- Token price oracles or USD-denominated value rendering
- NFT-specific UI (NFT data flows through generic event indexing, but no specialized views)
- Trace analysis or MEV detection
- Community labels or attestations
- Mobile-optimized UI (responsive but desktop-first)

---

## 3. Target users

### 3.1 Explorer user

Anyone who uses Etherscan, but wants something more real-time and developer-friendly. The web app's primary persona.

### 3.2 SDK developer

A third-party builder who wants to consume chain data without running their own indexer. They install `@axon/sdk`, write a few lines of typed code, and get either point-in-time data or a live stream. Examples of what they might build: dashboards, bots, alert systems, analytics tools, in-app activity feeds for their own dapp.

The SDK developer is the more important persona for project credibility — even if only ten people use the SDK, those ten people are likely at companies whose hiring managers will see the work.

---

## 4. v2 features — mapped, not built

Two features are designed in full but deferred. They are documented here so the v1 architecture can be evaluated against them.

### 4.1 Mempool ingestion

**What:** Subscribe to pending transactions, decode them, track their lifecycle (pending → confirmed or dropped), expose via the existing WebSocket protocol so the web app and SDK see them as a special class of event.

**How:** `eth_subscribe("newPendingTransactions", { includeTransactions: true })` on a paid RPC tier (Alchemy Growth, QuickNode, or self-hosted node). A new ingestion source registers on the existing ingestion bus. A separate `pending_transactions` table with short TTL (5-minute purge, or on confirmation). A lifecycle resolver cross-references against newly confirmed blocks to mark pending entries as `confirmed` or `dropped`.

**v1 hooks that unblock this:**
- `status` enum on the events table (`pending`, `confirmed`, `dropped`, `finalized`) — v1 only writes `confirmed`
- `status` filter in the WebSocket subscription protocol
- `PendingTransaction` type defined in the SDK
- Ingestion bus designed to accept multiple sources

**Honest limitations:**
- Coverage depends on the upstream RPC provider; private order flow (Flashbots Protect, MEV-Boost) is invisible
- L2 sequencer mempools are too ephemeral (sub-2-second lifespan) to be interesting; feature is per-chain-flagged
- Requires a paid RPC tier (~$50/mo entry)
- Reorgs that re-pending previously confirmed txs must be handled by the lifecycle resolver

### 4.2 Replay state from block N

**What:** Query a contract's storage at any historical block, return it decoded against the contract's storage layout. Adds caching, range queries, and a "time-travel" UI to contract pages.

**How:** Archive RPC (Alchemy Growth or equivalent) for `eth_call` and `eth_getStorageAt` with a `blockTag` parameter. The SDK exposes `getStorageAt`, `callAt`, and `getDecodedState`. The decoded variant uses the stored storage layout (Solidity compiler output) to map raw 32-byte slots to typed state. Redis-backed eternal cache (historical state never changes). Range queries fetch in parallel with rate limiting. UI adds a time-travel slider to contract pages.

**v1 hooks that unblock this:**
- `storage_layout` column on the contracts table
- v1's contract verification flow captures and stores the layout from day one
- SDK exposes `getStorageAt`, `callAt`, `getDecodedState` methods (throw `NotImplementedError` in v1)

**Honest limitations:**
- Thin wrapper on someone else's archive infrastructure; the value is in the caching, decoding, and UI layers on top, not in the historical data itself
- Cost scales with usage (each archive call hits the paid quota)
- Only works for verified contracts (unverified contracts show raw slots, not decoded state)
- `debug_traceCall` is not universally supported across RPC providers

---

## 5. Roadmap

### v1 — 6-week build, single chain (Ethereum mainnet)
- Week 1–2: Indexer foundation
- Week 3: Decoding + ingestion bus
- Week 4: API layer (REST + WebSocket)
- Week 5: TypeScript SDK
- Week 6: Frontend + ship

### v2 — independent features, implemented if and when
- Mempool ingestion
- Replay state from block N

Each v2 feature is independently scoped (~2–4 weeks each) and can be built or skipped without affecting the other. They are not blocking dependencies for anything else.

---

## 6. Deployment, openness, and auth

Axon Explorer is open source under MIT. Self-hosting is a first-class deployment mode — not a checkbox feature.

**The reference instance.** A single hosted deployment runs at `axon-explorer.poldo.pro` (frontend) and `api.axon-explorer.poldo.pro` (API). It serves as both the public demo and a usable free service. It runs on a single Hetzner CX22 VPS (€4.59/mo, 2 vCPU, 4 GB RAM, 40 GB disk) with Postgres + Timescale running locally on the same box. With `RETENTION_DAYS=3` and Timescale compression, steady-state disk usage is ~5 GB. The project is intentionally sized to stay at $5/mo forever; rate limits are real and tuned to keep the bill bounded.

**No backups in v1.** The reference instance does not back up the database. The indexer is a mirror of the source of truth, not the source of truth itself — if the database is lost, re-indexing from chain history restores everything within hours. Backups add operational complexity (storage costs, encryption keys, restore drills) that isn't justified for a demo. Self-hosters who need backups can add their own `pg_dump` cron job. The trade-off is deliberate, not an oversight.

**Self-hosting target.** The entire stack — indexer, API, frontend — runs on a single small VPS via Docker Compose. A single configuration file (or environment variables) picks the chain, RPC, and database connection.

**Auth is modular.** A deployment selects one of three modes at startup:

- **No auth** — anyone can call the API. Appropriate for private deployments behind a firewall or for personal use.
- **API keys (default for the reference instance)** — generated via the user portal. Anonymous callers get a baseline rate limit; wallet-signed-in users with generated keys get higher limits.
- **Custom** — operators can drop in their own auth middleware. The middleware contract is part of the API codebase.

The SDK is auth-agnostic: it accepts an optional `apiKey` and otherwise doesn't care which mode the server is running.

**User portal scope (v1).** Wallet-based sign-in (SIWE). Generate and revoke API keys. View basic usage stats. Pick a rate-limit tier (anonymous/signed-in only in v1; paid tiers explicitly out of scope). The portal exists as a few pages in the same Next.js frontend — not a separate service.

---

## 7. Stack summary

| Layer | Choice |
|---|---|
| Indexer | Rust + alloy + tokio + sqlx |
| API | TypeScript + Hono |
| Database | Postgres + TimescaleDB extension |
| Cache + pub/sub | Redis |
| Frontend | Next.js 14 (App Router) + shadcn/ui + Tailwind |
| Wallet | wagmi + viem + ConnectKit |
| SDK | TypeScript, published to npm |
| RPC | Alchemy (primary) + fallback provider |
| Hosting | Railway or Fly.io (backend) + Vercel (frontend) |

---

## 8. Success criteria for v1

- Live stream works end-to-end on Ethereum mainnet with sub-second latency
- `@axon/sdk` is published to npm with type definitions and at least three example apps in the docs
- The web app is deployed at a public URL and serves real Ethereum mainnet data
- The README includes a 60-second demo video showing the live stream and SDK in action
- The repo is public, the code is clean, the docs are complete enough for a third-party developer to install the SDK and ship something against it in under 30 minutes
