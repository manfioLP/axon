// SDK factory for the web app.
//
// One Axon instance per browser tab (client side) and one per request (server
// side) — both are cheap because the SDK only opens a WebSocket when something
// calls subscribe(). REST calls just use fetch.

import { Axon } from '@axon/sdk';

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8080';

const CHAIN_ID = Number(process.env.NEXT_PUBLIC_CHAIN_ID ?? 1);

let browserSingleton: Axon | null = null;

export function createServerClient(): Axon {
  return new Axon({ chainId: CHAIN_ID, apiUrl: API_URL });
}

export function getBrowserClient(): Axon {
  if (typeof window === 'undefined') {
    throw new Error('getBrowserClient must be called from a client component');
  }
  if (!browserSingleton) {
    browserSingleton = new Axon({ chainId: CHAIN_ID, apiUrl: API_URL });
  }
  return browserSingleton;
}

// Convenience presets used by the home-page live stream. The protocol takes
// either contractAddress or address per subscription; the "global feed" shape
// is a future server-side aggregation (see docs/SPECS.md §2.1). For v1 we
// subscribe to the two highest-volume seeded contracts so users see decoded
// activity immediately.
export const HOME_FEED_CONTRACTS = [
  {
    label: 'USDC',
    address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
  },
  {
    label: 'WETH',
    address: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
  },
] as const;
