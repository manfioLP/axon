import { NotImplementedError } from './errors.js';
import { RestClient } from './rest.js';
import type { AddressFilter, ContractFilter, EventHandler, Subscription } from './subscriptions.js';
import type {
  Address,
  Block,
  Contract,
  Event,
  HistoricalState,
  PaginatedResult,
  PendingTransaction,
  Transaction,
} from './types.js';
import { WsManager } from './ws.js';

export interface AxonConfig {
  chainId: number;
  apiUrl?: string;
  apiKey?: string;
  timeoutMs?: number;
  websocket?: {
    autoReconnect?: boolean;
    maxReconnectDelayMs?: number;
  };
}

const DEFAULT_API_URL = 'https://api.axon-explorer.poldo.pro';

export class Axon {
  readonly chainId: number;
  readonly apiUrl: string;
  readonly apiKey: string | undefined;

  readonly events: EventsResource;
  readonly transactions: TransactionsResource;
  readonly blocks: BlocksResource;
  readonly addresses: AddressesResource;
  readonly contracts: ContractsResource;
  readonly mempool: MempoolResource;
  readonly state: StateResource;

  private readonly ws: WsManager;

  constructor(config: AxonConfig) {
    this.chainId = config.chainId;
    this.apiUrl = config.apiUrl ?? DEFAULT_API_URL;
    this.apiKey = config.apiKey;

    const rest = new RestClient({
      apiUrl: this.apiUrl,
      apiKey: this.apiKey,
      timeoutMs: config.timeoutMs,
    });
    this.ws = new WsManager({
      wsUrl: `${httpToWs(this.apiUrl)}/v1/stream`,
      apiKey: this.apiKey,
      autoReconnect: config.websocket?.autoReconnect,
      maxReconnectDelayMs: config.websocket?.maxReconnectDelayMs,
    });

    this.events = new EventsResource(rest, this.ws);
    this.transactions = new TransactionsResource(rest);
    this.blocks = new BlocksResource(rest);
    this.addresses = new AddressesResource(rest, this.ws);
    this.contracts = new ContractsResource(rest);
    this.mempool = new MempoolResource();
    this.state = new StateResource();
  }

  async close(): Promise<void> {
    this.ws.stop();
  }
}

function httpToWs(url: string): string {
  if (url.startsWith('https://')) return `wss://${url.slice('https://'.length)}`;
  if (url.startsWith('http://')) return `ws://${url.slice('http://'.length)}`;
  return url;
}

interface ListEventsOptions {
  contractAddress?: string;
  address?: string;
  transactionHash?: string;
  blockNumber?: number;
  eventName?: string;
  limit?: number;
  cursor?: string;
}

class EventsResource {
  constructor(
    private readonly rest: RestClient,
    private readonly ws: WsManager,
  ) {}

  list(opts: ListEventsOptions = {}): Promise<PaginatedResult<Event>> {
    return this.rest.get<PaginatedResult<Event>>('/v1/events', {
      contractAddress: opts.contractAddress,
      address: opts.address,
      transactionHash: opts.transactionHash,
      blockNumber: opts.blockNumber,
      eventName: opts.eventName,
      limit: opts.limit,
      before: opts.cursor,
    });
  }

  subscribe(filter: ContractFilter, handler: EventHandler): Subscription {
    return this.ws.subscribe(filter, handler);
  }
}

class TransactionsResource {
  constructor(private readonly rest: RestClient) {}

  get(hash: string): Promise<Transaction> {
    return this.rest.get<Transaction>(`/v1/transactions/${hash}`);
  }
}

class BlocksResource {
  constructor(private readonly rest: RestClient) {}

  get(numberOrHash: number | string): Promise<Block> {
    return this.rest.get<Block>(`/v1/blocks/${numberOrHash}`);
  }

  list(opts: { limit?: number; cursor?: string } = {}): Promise<PaginatedResult<Block>> {
    return this.rest.get<PaginatedResult<Block>>('/v1/blocks', {
      limit: opts.limit,
      before: opts.cursor,
    });
  }
}

class AddressesResource {
  constructor(
    private readonly rest: RestClient,
    private readonly ws: WsManager,
  ) {}

  get(address: string): Promise<Address> {
    return this.rest.get<Address>(`/v1/addresses/${address}`);
  }

  events(
    address: string,
    opts: { eventName?: string; limit?: number; cursor?: string } = {},
  ): Promise<PaginatedResult<Event>> {
    return this.rest.get<PaginatedResult<Event>>(`/v1/addresses/${address}/events`, {
      eventName: opts.eventName,
      limit: opts.limit,
      before: opts.cursor,
    });
  }

  transactions(
    address: string,
    opts: { limit?: number; cursor?: string } = {},
  ): Promise<PaginatedResult<Transaction>> {
    return this.rest.get<PaginatedResult<Transaction>>(`/v1/addresses/${address}/transactions`, {
      limit: opts.limit,
      before: opts.cursor,
    });
  }

  subscribe(filter: AddressFilter, handler: EventHandler): Subscription {
    return this.ws.subscribe(filter, handler);
  }
}

class ContractsResource {
  constructor(private readonly rest: RestClient) {}

  get(address: string): Promise<Contract> {
    return this.rest.get<Contract>(`/v1/contracts/${address}`);
  }

  events(
    address: string,
    opts: { eventName?: string; limit?: number; cursor?: string } = {},
  ): Promise<PaginatedResult<Event>> {
    return this.rest.get<PaginatedResult<Event>>(`/v1/contracts/${address}/events`, {
      eventName: opts.eventName,
      limit: opts.limit,
      before: opts.cursor,
    });
  }

  verifyFromSourcify(address: string): Promise<Contract> {
    return this.rest.post<Contract>(`/v1/contracts/${address}/verify`, {
      source: 'sourcify',
    });
  }

  verifyManual(
    address: string,
    payload: {
      abi: unknown[];
      sourceCode?: string;
      compilerVersion?: string;
      storageLayout?: unknown;
    },
  ): Promise<Contract> {
    return this.rest.post<Contract>(`/v1/contracts/${address}/verify`, {
      source: 'manual',
      ...payload,
    });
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
