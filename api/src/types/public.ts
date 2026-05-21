// Public type entry point for downstream consumers (the `@axon/sdk`).
//
// This file re-exports the TypeScript types inferred from the API's Zod
// schemas. It is reachable via the package export `axon-explorer-api/types`
// — see `api/package.json` `exports`. Keeping the Zod runtime out of this
// entry means the SDK pays no runtime dependency cost for using the types.

export type { Event, EventStatus, EventListResponse, EventListQuery } from '../schemas/event.js';
export type {
  Transaction,
  TransactionListResponse,
  TransactionListQuery,
} from '../schemas/transaction.js';
export type { Block, BlockListQuery } from '../schemas/block.js';
export type { AddressSummary } from '../schemas/address.js';
export type { Contract } from '../schemas/contract.js';
export type { ErrorResponse, CursorPayload } from '../schemas/common.js';
