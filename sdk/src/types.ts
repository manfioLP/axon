// Public types for `@axon/sdk`.
//
// The API's Zod schemas are the single source of truth (see
// `api/src/schemas/`); inferred TypeScript types are re-exported here so SDK
// consumers get the same shapes the server validates against. No drift
// possible: change a schema in the API, the SDK type follows automatically.
//
// v2-preview types (PendingTransaction, HistoricalState) live here directly
// for now — those endpoints aren't on the API yet, so there's no schema to
// infer from. They will move to the API once v2 lands.

export type {
  Event,
  EventStatus,
  Transaction,
  Block,
  AddressSummary as Address,
  Contract,
  ErrorResponse,
} from 'axon-explorer-api/types';

export type DecodeConfidence = 100 | 50 | 0;

export type TransactionStatus = 'confirmed' | 'pending' | 'dropped' | 'finalized';

export interface PendingTransaction {
  chainId: number;
  hash: string;
  from: string;
  to: string | null;
  value: string;
  gasPrice: string;
  input: string;
  seenAt: string;
  status: TransactionStatus;
}

export interface HistoricalState {
  chainId: number;
  address: string;
  atBlock: number;
  slots: Record<string, string>;
  decoded: Record<string, unknown> | null;
}

export interface PaginatedResult<T> {
  data: T[];
  nextCursor: string | null;
}
