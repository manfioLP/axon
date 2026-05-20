# About Axon Explorer

> Source content for the `/about` page on axon-explorer.poldo.pro. This is the page the portfolio link on poldo.pro points to. Reviewers land here; users click through to `/` to use the working product.

---

## Hero

# Axon Explorer

### A real-time, developer-first EVM blockchain explorer.

**The axon between chain signals and your code.**

**[→ Launch the explorer](/)** &nbsp;&nbsp; **[→ Read the SDK docs](/docs)** &nbsp;&nbsp; **[→ View on GitHub](https://github.com/manfioLP/axon-explorer)**

---

## What this is

Axon Explorer is a modern open-source block explorer for Ethereum and EVM-compatible chains. It does two things existing explorers don't do well:

1. **Streams chain activity in real time.** Every decoded event from Ethereum mainnet flows through a WebSocket to your browser as it lands on chain. No polling, no refresh button. The page moves because the chain moves.

2. **Exposes everything through a typed SDK.** Anything you can see in the explorer, you can query from your own code in a few typed TypeScript lines. The SDK is the public contract — built first, treated as the product, not as an afterthought.

The name "axon" refers to the part of a neuron that transmits signals to other cells. That's structurally what this explorer does for blockchain data: it sits between the chain and the application, transmitting decoded signals to whoever subscribes.

---

## Why this exists

Most blockchain explorers were designed in 2017 and feel like it. They serve static HTML, refresh on click, treat the API as a footnote, and bury the mempool. They're tools for *looking up* things that already happened.

Axon Explorer is built for a different mental model: **the chain is a stream of signals, and the explorer is how you tune in.** Open the page and the chain is happening *in front of you*. Open the SDK and the same stream is available to your code in five lines.

The project is also a deliberate engineering showcase. The Rust indexer, the WebSocket fan-out, the reorg handling, the decoder fallback chain, the modular auth, the v2 hooks designed into v1 — each piece is intended to demonstrate considered engineering rather than just shipped features.

---

## The stack

Built with infrastructure you'd recognize, used in ways the explorer space hasn't really tried:

- **Rust indexer** — async, multi-task, reorg-aware, with a pluggable ingestion bus that v2 features slot into without rework
- **TypeScript API** — Hono on Node, serving REST and WebSocket from the same surface
- **Postgres + Timescale** — hypertables for events/transactions/blocks, regular tables for contracts and labels
- **Redis** — cache for hot endpoints, pub/sub for the fan-out from indexer to WebSocket subscribers
- **Next.js 14** — server-rendered explorer pages with live updates via WebSocket
- **`@axon/sdk`** — the typed TypeScript client, published to npm

The full architecture is documented and interactively diagrammed: **[/architecture](/architecture)**.

---

## v1, what ships

Two pillars:

- **Live event stream** — decoded events from Ethereum mainnet, streaming to the browser in near-real-time via WebSocket. Filterable by contract, by address, by event name. Reconnect-with-cursor protocol so clients don't miss events across disconnections. Reorg-aware.

- **First-class TypeScript SDK** — `@axon/sdk` on npm, typed, ergonomic. REST methods for events, transactions, addresses, contracts. WebSocket subscriptions matching the explorer's live feed. v2 features pre-typed so future releases are additive, not breaking.

Plus standard explorer pages, contract verification, search, watch lists, and a wallet-based user portal.

**Full v1 scope and sprint plan: [/roadmap](/roadmap)**

---

## v2, mapped not built

Two features are designed in full but explicitly deferred:

- **Mempool ingestion** — subscribe to pending transactions, track their lifecycle, expose via the same WebSocket protocol. Ethereum mainnet only; most L2s don't have a meaningful mempool.

- **Replay state from block N** — historical contract state at any block, decoded against the stored storage layout, powered by archive RPC with caching.

Both are real engineering work (mapping is not a fairy tale), both are independent of each other, both are unblocked by v1's architecture without retroactive rework.

**Full v2 mapping: [/roadmap](/roadmap)**

---

## Open source, self-hostable

The entire stack — indexer, API, frontend — is MIT-licensed and runs on a single small VPS via Docker Compose. Self-hosting is a first-class deployment mode.

Authentication is modular: deployments can run with no auth, with API keys, or with custom middleware. The reference instance at `axon-explorer.poldo.pro` runs with API keys and a wallet-based user portal for key management.

**[→ github.com/manfioLP/axon-explorer](https://github.com/manfioLP/axon-explorer)**

---

## Who built this

Built by Leo ([poldo.pro](https://poldo.pro)) — full-stack engineer working across Web3 infrastructure, ZK cryptography, and AI tooling. Eight-plus years across crypto, cloud, and product.

This project exists primarily as a portfolio artifact and a useful piece of OSS infrastructure, in that order. The explorer is hosted, the SDK is on npm, and the code is on GitHub. Use it, fork it, deploy your own.

---

## Quick links

- **[Launch explorer →](/)**
- **[Architecture diagram →](/architecture)**
- **[Roadmap →](/roadmap)**
- **[SDK docs →](/docs)**
- **[GitHub →](https://github.com/manfioLP/axon-explorer)**
- **[`@axon/sdk` on npm →](https://www.npmjs.com/package/@axon/sdk)**
