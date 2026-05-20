# @axon/sdk

> Typed TypeScript client for [Axon Explorer](https://axon-explorer.poldo.pro). Query indexed Ethereum data over REST. Subscribe to live decoded events over WebSocket. Open source, self-hostable, works in Node and the browser.

```ts
import { Axon } from '@axon/sdk';

const axon = new Axon({ chainId: 1 });

// Watch every USDC transfer as it happens, anywhere on mainnet.
axon.events.subscribe(
  { contractAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', eventName: 'Transfer' },
  (event) => {
    const { from, to, value } = event.params;
    console.log(`USDC: ${from} → ${to} (${value})`);
  }
);
```

Axon transmits chain signals to your code. The same WebSocket stream that powers the Axon Explorer UI is available to any application, with five lines of typed TypeScript.

---

## Install

```sh
npm install @axon/sdk
# or
pnpm add @axon/sdk
# or
bun add @axon/sdk
```

Requirements: Node 18+ or any modern browser. Zero peer dependencies.

---

## Quick start

### Query: get the last 100 Transfer events on a contract

```ts
import { Axon } from '@axon/sdk';

const axon = new Axon({ chainId: 1 });

const result = await axon.events.list({
  contractAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
  eventName: 'Transfer',
  limit: 100,
});

for (const event of result.data) {
  console.log(event.params); // { from, to, value } — typed
}
```

### Subscribe: watch live events as they confirm

```ts
const subscription = axon.events.subscribe(
  { contractAddress: '0x...', eventName: 'Transfer' },
  (event) => {
    console.log('new event:', event.params);
  }
);

// Later, when you're done:
await subscription.close();
```

That's the entire surface for the 80% case. Everything else is refinement.

---

## Core concepts

### The client

A single `Axon` instance manages REST calls and a shared WebSocket connection. Reuse it across your app — don't create one per request.

```ts
const axon = new Axon({
  chainId: 1,                          // 1 = Ethereum mainnet (the only v1 chain)
  apiUrl: 'https://api.axon-explorer.poldo.pro',  // override for self-hosted instances
  apiKey: process.env.AXON_API_KEY,    // optional; raises your rate limit
});
```

The public reference instance at `api.axon-explorer.poldo.pro` is free to use, with rate limits sized for the modest server it runs on. If you need more, **self-host**: the entire stack is open source ([github.com/manfioLP/axon-explorer](https://github.com/manfioLP/axon-explorer)) and runs comfortably on a single small VPS. An API key is optional; on the public instance it raises your rate limit, on a self-hosted instance it does whatever you configure it to.

### Events

The central primitive. Every decoded log from every indexed contract is an `Event`:

```ts
type Event = {
  chainId: number;
  blockNumber: number;
  blockTimestamp: string;          // ISO 8601
  transactionHash: string;
  logIndex: number;
  contractAddress: string;
  eventName: string | null;        // null if undecoded
  params: Record<string, unknown>; // typed when ABI is known
  status: 'confirmed' | 'pending' | 'dropped' | 'finalized';
  decodeConfidence: 100 | 50 | 0;  // 100 = ABI match, 50 = 4byte fallback, 0 = raw
};
```

The `status` field is always `confirmed` in v1. Other values are reserved for v2 mempool support — see [v2 preview](#v2-preview).

### Transactions, addresses, contracts

Three more first-class resources, each with `get` and (where it makes sense) `list`:

```ts
await axon.transactions.get('0x...');

await axon.addresses.get('0xVitalik...');
await axon.addresses.events('0x...', { limit: 50 });

await axon.contracts.get('0xUSDC...');     // includes ABI and source if verified
await axon.contracts.events('0xUSDC...');
```

### Pagination

All list endpoints use cursor-based pagination. Don't use page numbers; they don't scale.

```ts
let cursor: string | undefined;

do {
  const page = await axon.events.list({
    contractAddress: '0x...',
    limit: 100,
    cursor,
  });

  for (const event of page.data) {
    /* ... */
  }

  cursor = page.nextCursor;
} while (cursor);
```

---

## Live subscriptions

This is where Axon earns its name. Live subscriptions stream decoded events to your code in near-real-time over a single WebSocket connection, multiplexed across however many filters you've registered.

### Subscribe to a contract

```ts
const sub = axon.events.subscribe(
  { contractAddress: '0xUSDC...', eventName: 'Transfer' },
  (event) => {
    /* fires on every matching event */
  }
);
```

### Subscribe to an address

```ts
const sub = axon.addresses.subscribe(
  { address: '0xVitalik...' },
  (event) => {
    /* fires on any event involving this address */
  }
);
```

### Multiple subscriptions on one connection

The SDK opens at most one WebSocket per `Axon` instance. Subscribing to ten different filters does not open ten connections.

```ts
const usdc  = axon.events.subscribe({ contractAddress: '0xUSDC...' }, onUsdc);
const dai   = axon.events.subscribe({ contractAddress: '0xDAI...'  }, onDai);
const wbtc  = axon.events.subscribe({ contractAddress: '0xWBTC...' }, onWbtc);

await Promise.all([usdc.close(), dai.close(), wbtc.close()]);
```

### Resilience

Subscriptions automatically reconnect on transient network failures and replay events you missed during the disconnection (up to a 5-minute server-side buffer). You do not have to handle this yourself; it just works.

If you care about gaps beyond the buffer, listen for the `gap` event and reconcile via REST:

```ts
const sub = axon.events.subscribe({ contractAddress: '0x...' }, onEvent);

sub.on('gap', async ({ fromBlock, toBlock }) => {
  // We missed events from fromBlock to toBlock — backfill via REST.
  const missed = await axon.events.list({
    contractAddress: '0x...',
    fromBlock,
    toBlock,
  });
  for (const event of missed.data) onEvent(event);
});
```

### Reorg handling

Reorgs are not silent. When the indexer detects that a block your subscription saw is no longer canonical, you receive a `rewind` event:

```ts
sub.on('rewind', ({ fromBlock, toBlock }) => {
  // Events from blocks (toBlock, fromBlock] are no longer canonical.
  // Discard them from any local state you've built.
});
```

This matters: if you're building anything that mutates state in response to events (databases, dashboards with persistent UI), you need to handle rewinds. The SDK exposes them as a first-class concern rather than papering over them.

---

## Error handling

All errors are subclasses of `AxonError`:

```ts
import { Axon, RateLimitError, NotImplementedError, NotFoundError } from '@axon/sdk';

try {
  const tx = await axon.transactions.get('0x...');
} catch (err) {
  if (err instanceof RateLimitError) {
    // err.retryAfterMs tells you when to try again
  } else if (err instanceof NotFoundError) {
    // 404 — transaction not indexed (yet, or ever)
  } else if (err instanceof NotImplementedError) {
    // You called a v2 method in v1 — see below
  } else {
    throw err;
  }
}
```

---

## v2 preview

Some methods exist in the SDK today but throw `NotImplementedError` until the v2 features ship. They are typed correctly, so you can write code against them now and only the runtime behavior will change.

### Mempool (`axon.mempool`)

```ts
// Throws NotImplementedError in v1.
await axon.mempool.list({ address: '0x...' });

axon.mempool.subscribe({ address: '0x...' }, (pending) => {
  // pending.status === 'pending' | 'confirmed' | 'dropped'
});
```

When v2 ships, these methods start returning real data with no changes to your type signatures. Mempool support is per-chain: Ethereum mainnet will support it; most L2s will not, due to sequencer mempool semantics.

### Historical state (`axon.state`)

```ts
// Throws NotImplementedError in v1.
await axon.state.get('0xContract...', { atBlock: 18000000 });
await axon.state.callAt({ to: '0x...', data: '0x...' }, { atBlock: 18000000 });
```

When v2 ships, these will read historical contract state (decoded against the contract's storage layout where available) via archive RPC, with caching.

Methods that throw in v1 are clearly marked as `@v2-preview` in the JSDoc.

---

## Configuration reference

```ts
new Axon({
  chainId: 1,              // required; 1 = Ethereum mainnet
  apiUrl?: string,         // default: 'https://api.axon-explorer.poldo.pro'
  apiKey?: string,         // optional; raises rate limits
  timeout?: number,        // REST request timeout in ms (default: 30000)
  retries?: number,        // REST retry count on 5xx (default: 2)
  websocket?: {
    autoReconnect?: boolean,  // default: true
    maxReconnectDelay?: number, // default: 30000ms
  }
});
```

---

## API reference

Full method-level docs and type signatures: **[axon-explorer.poldo.pro/docs](https://axon-explorer.poldo.pro/docs)**.

The reference is generated from the TypeScript source, so it always matches the published version.

---

## Self-hosting

Axon Explorer is open source under MIT, and self-hosting is a first-class deployment model — not an afterthought. The full stack (Rust indexer, TypeScript API, Next.js frontend) runs on a single small VPS. Configuration is via environment variables: pick a chain, point at an RPC, hand it a Postgres connection string, run it.

```ts
const axon = new Axon({
  chainId: 8453,                          // e.g., Base
  apiUrl: 'https://my-axon.example.com',
});
```

**Authentication is modular.** A deployment can run with:
- **No auth** — anyone can call the API (simplest; appropriate for private deployments behind a firewall)
- **API keys** — generated via the included user portal, with configurable per-key rate limits
- **Custom** — drop in your own auth middleware

The public reference instance at `axon-explorer.poldo.pro` runs the API-key mode with a free anonymous tier and higher limits for wallet-signed-in users.

See the [monorepo](https://github.com/manfioLP/axon-explorer) for deployment instructions.

---

## License

MIT.
