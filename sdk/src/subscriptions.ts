import type { Event } from './types.js';

export interface ContractFilter {
  contractAddress: string;
  eventName?: string;
}

export interface AddressFilter {
  address: string;
}

export interface SubscriptionEvents {
  gap: { fromBlock: number; toBlock: number };
  rewind: { fromBlock: number; toBlock: number };
}

export interface Subscription {
  close(): Promise<void>;
  on<K extends keyof SubscriptionEvents>(
    event: K,
    handler: (payload: SubscriptionEvents[K]) => void,
  ): void;
}

export type EventHandler = (event: Event) => void;
