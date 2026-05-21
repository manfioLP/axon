// Subscription registry.
//
// Maps `(contractAddress | address) → Set<Subscription>`. The Redis subscriber
// consults this on each incoming event to fan out to matching connections.
// Address-keyed subscriptions also receive events where the address appears
// in any indexed topic — that match is computed at fan-out time using the
// event's raw topics, not stored in the registry.

import type { WSContext } from 'hono/ws';
import type { Event } from '../schemas/event.js';
import type { AddressFilter, ContractFilter } from './protocol.js';

export interface ContractSubscription {
  kind: 'contract';
  ws: WSContext;
  connectionId: string;
  subscriptionId: string;
  filter: ContractFilter;
}

export interface AddressSubscription {
  kind: 'address';
  ws: WSContext;
  connectionId: string;
  subscriptionId: string;
  filter: AddressFilter;
}

export type Subscription = ContractSubscription | AddressSubscription;

export class SubscriptionRegistry {
  private byContract = new Map<string, Set<Subscription>>();
  private byAddress = new Map<string, Set<Subscription>>();
  private byConnection = new Map<string, Map<string, Subscription>>();

  add(sub: Subscription): void {
    const conn = this.byConnection.get(sub.connectionId) ?? new Map();
    conn.set(sub.subscriptionId, sub);
    this.byConnection.set(sub.connectionId, conn);

    const key = subscriptionKey(sub);
    const idx = sub.kind === 'contract' ? this.byContract : this.byAddress;
    const set = idx.get(key) ?? new Set();
    set.add(sub);
    idx.set(key, set);
  }

  removeOne(connectionId: string, subscriptionId: string): Subscription | null {
    const conn = this.byConnection.get(connectionId);
    const sub = conn?.get(subscriptionId);
    if (!sub) return null;
    conn?.delete(subscriptionId);
    if (conn && conn.size === 0) this.byConnection.delete(connectionId);

    const key = subscriptionKey(sub);
    const idx = sub.kind === 'contract' ? this.byContract : this.byAddress;
    const set = idx.get(key);
    set?.delete(sub);
    if (set && set.size === 0) idx.delete(key);
    return sub;
  }

  removeConnection(connectionId: string): Subscription[] {
    const conn = this.byConnection.get(connectionId);
    if (!conn) return [];
    const removed: Subscription[] = [];
    for (const subId of [...conn.keys()]) {
      const sub = this.removeOne(connectionId, subId);
      if (sub) removed.push(sub);
    }
    return removed;
  }

  /**
   * Find every subscription whose filter matches this event. Returns all
   * matching subscriptions; the caller decides what to do per-match.
   */
  matchEvent(event: Event): Subscription[] {
    const out: Subscription[] = [];
    // contract subscribers — keyed by contractAddress
    const contractSubs = this.byContract.get(event.contractAddress);
    if (contractSubs) {
      for (const sub of contractSubs) {
        if (sub.kind !== 'contract') continue;
        if (sub.filter.eventName && sub.filter.eventName !== event.eventName) continue;
        if (sub.filter.status && !sub.filter.status.includes(event.status)) continue;
        out.push(sub);
      }
    }
    // address subscribers — keyed by participating address. Match the
    // emitting contract OR any indexed topic (topics 1..3 contain
    // padded addresses; we don't decode them here, the indexer does
    // when populating decoded_params, but the registry matches on the
    // address-as-key directly).
    const candidates = collectAddressCandidates(event);
    for (const addr of candidates) {
      const subs = this.byAddress.get(addr);
      if (!subs) continue;
      for (const sub of subs) {
        if (sub.kind !== 'address') continue;
        if (sub.filter.status && !sub.filter.status.includes(event.status)) continue;
        out.push(sub);
      }
    }
    return out;
  }

  /**
   * All active subscriptions. Used by reorg fan-out — every connected client
   * gets a rewind so they can drop affected events, even if we can't be sure
   * which ones were affected.
   */
  allSubscriptions(): Subscription[] {
    const out: Subscription[] = [];
    for (const conn of this.byConnection.values()) {
      for (const sub of conn.values()) out.push(sub);
    }
    return out;
  }

  size(): { connections: number; subscriptions: number } {
    let subs = 0;
    for (const conn of this.byConnection.values()) subs += conn.size;
    return { connections: this.byConnection.size, subscriptions: subs };
  }
}

function subscriptionKey(sub: Subscription): string {
  return sub.kind === 'contract'
    ? sub.filter.contractAddress.toLowerCase()
    : sub.filter.address.toLowerCase();
}

function collectAddressCandidates(event: Event): string[] {
  const candidates = new Set<string>();
  candidates.add(event.contractAddress);
  if (event.params && typeof event.params === 'object') {
    for (const v of Object.values(event.params)) {
      if (typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v)) {
        candidates.add(v.toLowerCase());
      }
    }
  }
  return [...candidates];
}
