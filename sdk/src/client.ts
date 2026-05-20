import { NotImplementedError } from './errors.js';
import type {
  AddressFilter,
  ContractFilter,
  EventHandler,
  Subscription,
} from './subscriptions.js';
import type {
  Address,
  Contract,
  Event,
  HistoricalState,
  PaginatedResult,
  PendingTransaction,
  Transaction,
} from './types.js';

export interface AxonConfig {
  chainId: number;
  apiUrl?: string;
  apiKey?: string;
  timeout?: number;
  retries?: number;
  websocket?: {
    autoReconnect?: boolean;
    maxReconnectDelay?: number;
  };
}

const DEFAULT_API_URL = 'https://api.axon-explorer.poldo.pro';

export class Axon {
  readonly chainId: number;
  readonly apiUrl: string;
  readonly apiKey: string | undefined;

  readonly events: EventsResource;
  readonly transactions: TransactionsResource;
  readonly addresses: AddressesResource;
  readonly contracts: ContractsResource;
  readonly mempool: MempoolResource;
  readonly state: StateResource;

  constructor(config: AxonConfig) {
    this.chainId = config.chainId;
    this.apiUrl = config.apiUrl ?? DEFAULT_API_URL;
    this.apiKey = config.apiKey;

    this.events = new EventsResource();
    this.transactions = new TransactionsResource();
    this.addresses = new AddressesResource();
    this.contracts = new ContractsResource();
    this.mempool = new MempoolResource();
    this.state = new StateResource();
  }
}

interface ListEventsOptions {
  contractAddress?: string;
  address?: string;
  eventName?: string;
  fromBlock?: number;
  toBlock?: number;
  limit?: number;
  cursor?: string;
}

class EventsResource {
  // TODO: implement
  async list(_options: ListEventsOptions): Promise<PaginatedResult<Event>> {
    return { data: [], nextCursor: null };
  }

  // TODO: implement
  subscribe(_filter: ContractFilter, _handler: EventHandler): Subscription {
    return stubSubscription();
  }
}

class TransactionsResource {
  // TODO: implement
  async get(_hash: string): Promise<Transaction | null> {
    return null;
  }
}

class AddressesResource {
  // TODO: implement
  async get(_address: string): Promise<Address | null> {
    return null;
  }

  // TODO: implement
  async events(
    _address: string,
    _options?: { limit?: number; cursor?: string },
  ): Promise<PaginatedResult<Event>> {
    return { data: [], nextCursor: null };
  }

  // TODO: implement
  subscribe(_filter: AddressFilter, _handler: EventHandler): Subscription {
    return stubSubscription();
  }
}

class ContractsResource {
  // TODO: implement
  async get(_address: string): Promise<Contract | null> {
    return null;
  }

  // TODO: implement
  async events(
    _address: string,
    _options?: { eventName?: string; limit?: number; cursor?: string },
  ): Promise<PaginatedResult<Event>> {
    return { data: [], nextCursor: null };
  }
}

class MempoolResource {
  /** @v2-preview */
  async list(_options: { address?: string }): Promise<PaginatedResult<PendingTransaction>> {
    throw new NotImplementedError('mempool.list');
  }

  /** @v2-preview */
  subscribe(
    _filter: { address?: string },
    _handler: (pending: PendingTransaction) => void,
  ): Subscription {
    throw new NotImplementedError('mempool.subscribe');
  }
}

class StateResource {
  /** @v2-preview */
  async get(_address: string, _options: { atBlock: number }): Promise<HistoricalState> {
    throw new NotImplementedError('state.get');
  }

  /** @v2-preview */
  async callAt(
    _call: { to: string; data: string },
    _options: { atBlock: number },
  ): Promise<string> {
    throw new NotImplementedError('state.callAt');
  }
}

function stubSubscription(): Subscription {
  return {
    async close() {
      // TODO: implement
    },
    on() {
      // TODO: implement
    },
  };
}
